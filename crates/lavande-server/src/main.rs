//! `lavande-server` : l'hôte headless 24/7 d'une boîte Lavande, qui rend les
//! clients PC/Android et le Webmail « fins » — une seule connexion IDLE, un
//! seul index FTS5, aucune donnée de compte chez le client (plan §1).
//!
//! La Phase 2a livre l'authentification : OIDC Authentik + cookie de session
//! pour le Webmail, jeton du démon conservé pour les clients, `/api/health`
//! enrichi. La Phase 2b y ajoute les jetons d'appareil (`lvd_…`), l'appairage par
//! code court et leur révocation. La Phase 3 centralise la planification, les
//! préférences, le cache d'agenda et le réveil push, et lance les workers qui les
//! tiennent à jour. L'IA centralisée reste la Phase 4.
//!
//! L'arbre des modules vit dans `lib.rs` : les tests d'intégration et la
//! Phase 4c consomment `lavande_server::ai`, que seul un crate de bibliothèque
//! peut exposer.

use std::process;
use std::sync::Arc;

use lavande_mail_api::api_routes;
use lavande_mail_api::cors;
use lavande_mail_api::events;
use lavande_mail_api::shutdown_signal;
use lavande_mail_api::state::AppState;
use lavande_mail_api::token::TOKEN_FILE;
use lavande_server::auth::{self, require_session_or_token};
use lavande_server::config::Config;
use lavande_server::db::{ServerDb, SERVER_DB_FILE};
use lavande_server::state::ServerState;
use lavande_server::{
    ai_api, ai_workers, backup, calendar, devices, planning, prefs, push, webmail, widget_api,
};
use tokio::net::TcpListener;
use tower_http::compression::CompressionLayer;

/// Adds long-lived immutable cache headers to Vite's content-hashed `/assets/*`
/// files and `no-cache` to HTML SPA responses so clients revalidate `index.html`.
async fn webmail_cache_headers(
    request: axum::http::Request<axum::body::Body>,
    next: axum::middleware::Next,
) -> axum::response::Response {
    let path = request.uri().path().to_string();
    let mut response = next.run(request).await;
    if !response
        .headers()
        .contains_key(axum::http::header::CACHE_CONTROL)
    {
        if path.starts_with("/assets/") {
            response.headers_mut().insert(
                axum::http::header::CACHE_CONTROL,
                axum::http::HeaderValue::from_static("public, max-age=31536000, immutable"),
            );
        } else if !path.starts_with("/api/") && !path.starts_with("/auth/") {
            response.headers_mut().insert(
                axum::http::header::CACHE_CONTROL,
                axum::http::HeaderValue::from_static("no-cache"),
            );
        }
    }
    response
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .init();
    if let Err(error) = run().await {
        tracing::error!(error = %error, "lavande-server s'arrête");
        eprintln!("lavande-server : {error}");
        process::exit(1);
    }
}

async fn run() -> Result<(), String> {
    let config = Config::from_env()?;
    let mail = Arc::new(
        AppState::open(&config.data_dir, config.tls)
            .await
            .map_err(|error| format!("ouverture de {} : {error}", config.data_dir.display()))?,
    );

    // Le serveur headless n'a que l'environnement pour secret : `secrets.enc`
    // et `daemon-token` vivent dans le répertoire de données, dont la clé
    // maître vient de systemd (LAVANDE_SECRETS_KEY_FILE).
    let db_path = config.data_dir.join(SERVER_DB_FILE);
    let server_db = ServerDb::open(&db_path)?;
    server_db.migrate()?;

    let oidc = auth::open(config.oidc.clone())?;
    // Le `redirect_uri` d'Authentik et le cookie `Secure` dérivent de la base
    // publique : laissée au défaut du démon local, l'authentification tournerait
    // en boucle sans que rien ne le dise.
    let public_url = mail.public_url().to_string();
    if oidc.is_some() && !public_url.starts_with("https://") {
        tracing::warn!(
            %public_url,
            "OIDC actif avec une base publique non https : le cookie de session sera refusé par le \
             navigateur, renseignez LAVANDE_MAIL_PUBLIC_URL"
        );
    }
    // Le bundle est résolu avant l'état : `/api/health` annonce la capacité
    // `webmail`, qui est exactement « un index.html est installé ».
    let webmail = webmail::fallback(&config.webmail_dir);
    let server = Arc::new(ServerState {
        public_url,
        mail: Arc::clone(&mail),
        db: Arc::new(server_db),
        webmail: webmail.is_some(),
        oidc,
        ntfy: config.ntfy.clone(),
        pairing_failures: std::sync::Mutex::new(std::collections::VecDeque::new()),
        local_login_failures: std::sync::Mutex::new(std::collections::VecDeque::new()),
        calendar_refresh_lock: tokio::sync::Mutex::new(()),
    });

    // Deux étages : `/auth/*` hors authentification (c'est le point d'entrée),
    // puis l'API de `mail-api` et les routes du serveur — appareils, planification,
    // préférences, agenda, widget, IA — derrière la session du Webmail, un jeton
    // d'appareil ou le jeton du démon, avec le CORS que la coquille Tauri en mode
    // `remote` exige.
    let mut router = auth::router()
        .with_state(Arc::clone(&server))
        .layer(cors())
        .merge(
            api_routes(Arc::clone(&mail))
                .merge(auth::local_api_router().with_state(Arc::clone(&server)))
                .merge(devices::router().with_state(Arc::clone(&server)))
                .merge(planning::router().with_state(Arc::clone(&server)))
                .merge(prefs::router().with_state(Arc::clone(&server)))
                .merge(calendar::router().with_state(Arc::clone(&server)))
                .merge(widget_api::router().with_state(Arc::clone(&server)))
                .merge(ai_api::router().with_state(Arc::clone(&server)))
                .merge(backup::router().with_state(Arc::clone(&server)))
                .layer(axum::middleware::from_fn_with_state(
                    Arc::clone(&server),
                    require_session_or_token,
                ))
                .layer(cors()),
        );
    if let Some(webmail) = webmail {
        tracing::info!(dir = %config.webmail_dir.display(), "webmail servi en repli SPA");
        router = router
            .fallback_service(webmail)
            .layer(axum::middleware::from_fn(webmail_cache_headers));
    }
    router = router.layer(CompressionLayer::new());

    let listener = TcpListener::bind(&config.bind)
        .await
        .map_err(|error| format!("impossible d'écouter sur {} : {error}", config.bind))?;
    let address = listener
        .local_addr()
        .map_err(|error| format!("adresse locale illisible : {error}"))?;
    tracing::info!(
        %address,
        data = %config.data_dir.display(),
        token_file = %config.data_dir.join(TOKEN_FILE).display(),
        server_db = %db_path.display(),
        public_url = %server.public_url,
        oidc = server.oidc.is_some(),
        webmail = server.webmail,
        "lavande-server écoute"
    );

    events::watch_all(&mail).await;
    // Les workers de la Phase 3 : cache d'agenda relu toutes les quinze minutes
    // (premier passage immédiat), réveil push des appareils inscrits, et la
    // synchro douce périodique des dossiers et des carnets côté démon.
    calendar::spawn_poller(Arc::clone(&server));
    match push::spawn_dispatcher(Arc::clone(&server)) {
        Some(_) => tracing::info!(
            ntfy = server.ntfy.as_deref().unwrap_or_default(),
            "réveil push actif"
        ),
        None => tracing::info!("réveil push désactivé (LAVANDE_NTFY_URL vide)"),
    }
    events::spawn_periodic_sync(&mail);
    // Les workers IA de fond de la Phase 4c-2 : extraction des tâches et
    // rendez-vous des mails récents, descriptions, résumé de la plage courante
    // et purge des caches IA. Comme les précédents, ils vivent avec le serveur.
    ai_workers::spawn(Arc::clone(&server));
    backup::spawn_scheduler(Arc::clone(&server));
    tracing::info!(
        consentement = ai_api::summary_config(&server).llm_consent,
        "workers IA de fond actifs (extraction, résumé, purge)"
    );
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|error| format!("serveur arrêté : {error}"))
}
