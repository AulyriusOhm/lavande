//! `lavande-server` : l'hôte headless 24/7 d'une boîte Lavande, qui rend les
//! clients PC/Android et le Webmail « fins » — une seule connexion IDLE, un
//! seul index FTS5, aucune donnée de compte chez le client (plan §1).
//!
//! La Phase 1 ne livre que le socle : le routeur de `mail-api` derrière une
//! authentification provisoire, `server.db` migrée, et le bundle Webmail en
//! repli. Aucun worker (calendriers, IA) : ce sont les phases 3 et 4.

mod config;
mod db;
mod webmail;

use std::process;
use std::sync::Arc;

use lavande_mail_api::api_routes;
use lavande_mail_api::auth::require_token;
use lavande_mail_api::cors;
use lavande_mail_api::events;
use lavande_mail_api::shutdown_signal;
use lavande_mail_api::state::AppState;
use lavande_mail_api::token::TOKEN_FILE;
use tokio::net::TcpListener;

use crate::config::Config;
use crate::db::{ServerDb, SERVER_DB_FILE};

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
    let state = Arc::new(
        AppState::open(&config.data_dir, config.tls)
            .await
            .map_err(|error| format!("ouverture de {} : {error}", config.data_dir.display()))?,
    );

    // Le serveur headless n'a que l'environnement pour secret : `secrets.enc`
    // et `daemon-token` vivent dans le répertoire de données, dont la clé
    // maître vient de systemd (LAVANDE_SECRETS_KEY_FILE).
    let db_path = config.data_dir.join(SERVER_DB_FILE);
    // La poignée reste ouverte : les routes des phases 2–4 (sessions, appareils,
    // planification, caches IA) s'y brancheront depuis ce même `run`.
    let server_db = ServerDb::open(&db_path)?;
    server_db.migrate()?;

    // Auth provisoire : le jeton `daemon-token` du démon local protège l'API
    // tant que la Phase 2 n'a pas apporté OIDC (Webmail) et jetons d'appareil
    // révocables (PC/Android). Le CORS est conservé pour la coquille Tauri qui
    // interrogera ce serveur en mode `remote`.
    let mut router = api_routes(Arc::clone(&state))
        .layer(axum::middleware::from_fn_with_state(
            Arc::clone(&state),
            require_token,
        ))
        .layer(cors());
    if let Some(webmail) = webmail::fallback(&config.webmail_dir) {
        tracing::info!(dir = %config.webmail_dir.display(), "webmail servi en repli SPA");
        router = router.fallback_service(webmail);
    }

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
        "lavande-server écoute"
    );

    events::watch_all(&state).await;
    axum::serve(listener, router)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|error| format!("serveur arrêté : {error}"))
}
