//! HTTP API of the Lavande mail daemon: the router lives here so the tests can
//! drive it without a socket.

#![forbid(unsafe_code)]

pub mod auth;
pub mod backup;
pub mod calendar_sources;
pub mod config_file;
pub mod copilot;
pub mod decision;
pub mod discovery;
pub mod dns;
pub mod dto;
pub mod error;
pub mod events;
pub mod llm;
pub mod oauth_flow;
pub mod pgp_keys;
pub mod private_file;
pub mod routes;
pub mod rspamd;
pub mod secrets;
pub mod state;
pub mod sync_secrets;
pub mod token;
pub mod widget;
pub mod widget_agenda;

use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::State;
use axum::http::{header, HeaderName, HeaderValue, Method};
use axum::routing::get;
use axum::{Json, Router};
use tokio::signal;
use tower_http::compression::CompressionLayer;
use tower_http::cors::CorsLayer;

use crate::dto::Health;
use crate::state::AppState;

use lavande_mail::tls::TlsOptions;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

async fn health(State(state): State<Arc<AppState>>) -> Json<Health> {
    Json(Health {
        status: "ok",
        version: VERSION,
        public_url: state.public_url().to_string(),
        oauth_providers: crate::oauth_flow::server_configured_providers(),
    })
}

/// Origines qui parlent réellement au démon : la coquille Tauri (Linux et macOS
/// en `tauri://localhost`, Windows en `tauri.localhost` https par défaut ou http
/// si le schéma est forcé, Android avec les deux) et le dev server Vite
/// (`strictPort`, donc toujours 1420). L'app servie par le portail nginx n'est
/// pas concernée : elle joint `/lavande/api/` en même origine.
const ALLOWED_ORIGINS: [&str; 5] = [
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    "http://localhost:1420",
    "http://127.0.0.1:1420",
];

/// The webview of the desktop/mobile shell runs on another origin, so the
/// routeur accepts it explicitly; the daemon only ever listens on loopback.
/// Une origine absente de la liste ne reçoit aucun en-tête CORS : le navigateur
/// refuse de lire la réponse, la requête elle-même n'est pas coupée.
///
/// `last-event-id` et `accept` sont ceux du flux SSE remote : le client y rejoue
/// son curseur et demande `text/event-stream`.
pub fn cors() -> CorsLayer {
    CorsLayer::new()
        .allow_origin(ALLOWED_ORIGINS.map(HeaderValue::from_static))
        .allow_methods([
            Method::GET,
            Method::POST,
            Method::PUT,
            Method::PATCH,
            Method::DELETE,
            Method::OPTIONS,
        ])
        .allow_headers([
            header::AUTHORIZATION,
            header::CONTENT_TYPE,
            header::ACCEPT,
            HeaderName::from_static("last-event-id"),
        ])
}

/// Les routes de l'API, sans authentification ni CORS : le démon les sert
/// derrière `app`, et un hôte serveur peut les composer librement (session
/// Webmail, jetons d'appareil) sans hériter du jeton local du démon.
pub fn api_routes(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .merge(routes::accounts::router())
        .merge(routes::ai::router())
        .merge(routes::decision::router())
        .merge(routes::calendars::router())
        .merge(routes::contacts::router())
        .merge(routes::counts::router())
        .merge(routes::discover::router())
        .merge(routes::mail::router())
        .merge(routes::oauth::router())
        .merge(routes::pgp::router())
        .merge(routes::search::router())
        .merge(routes::sync::router())
        .merge(routes::events::router())
        .merge(routes::zimbra::router())
        .with_state(state)
}

/// Le routeur du démon local : le jeton du fichier `daemon-token` sur toutes les
/// routes, plus le CORS exigé par la webview Tauri. Comportement inchangé pour
/// `lavande-maild` et la coquille Tauri.
pub fn app(state: Arc<AppState>) -> Router {
    api_routes(Arc::clone(&state))
        .merge(routes::backup::router().with_state(Arc::clone(&state)))
        .layer(CompressionLayer::new())
        .layer(axum::middleware::from_fn_with_state(
            state,
            auth::require_token,
        ))
        .layer(cors())
}

/// Résout à la demande d'arrêt du superviseur (Ctrl-C, ou SIGTERM de systemd) :
/// partagé par le démon et l'hôte serveur pour que les deux s'arrêtent de la
/// même façon.
pub async fn shutdown_signal() {
    let interrupt = async {
        let _ = signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let terminate = async {
        match signal::unix::signal(signal::unix::SignalKind::terminate()) {
            Ok(mut stream) => {
                stream.recv().await;
            }
            Err(error) => tracing::warn!(error = %error, "signal SIGTERM indisponible"),
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = interrupt => {}
        _ = terminate => {}
    }
    tracing::info!("arrêt demandé");
}

/// Binds `bind` and serves the API until the process ends. Used by the daemon
/// and by the Tauri shell, which embeds the router in the app itself.
pub async fn serve(bind: &str, data_dir: PathBuf, tls: TlsOptions) -> Result<(), String> {
    let state = Arc::new(
        AppState::open(&data_dir, tls)
            .await
            .map_err(|error| format!("ouverture de {} : {error}", data_dir.display()))?,
    );
    let listener = tokio::net::TcpListener::bind(bind)
        .await
        .map_err(|error| format!("impossible d'écouter sur {bind} : {error}"))?;
    tracing::info!(
        address = bind,
        data = %data_dir.display(),
        token_file = %data_dir.join(token::TOKEN_FILE).display(),
        "API mail à l'écoute"
    );
    events::watch_all(&state).await;
    events::spawn_background_folder_sync(&state);
    backup::spawn_local_scheduler(Arc::clone(&state));
    axum::serve(listener, app(state))
        .await
        .map_err(|error| format!("serveur arrêté : {error}"))
}
