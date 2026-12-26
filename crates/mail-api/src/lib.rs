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
pub mod extensions;
pub mod llm;
pub mod oauth_flow;
pub mod pgp_keys;
pub mod private_file;
pub mod routes;
pub use extensions::rspamd;
pub mod secrets;
pub mod state;
pub mod sync_secrets;
pub mod token;
pub mod vertex;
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
        oauth_providers: state.configured_oauth_providers().await,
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
        .merge(extensions::router())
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

/// Taille maximale du fichier de log avant rotation (`daemon.log` → `daemon.log.1`).
const MAX_LOG_BYTES: u64 = 5 * 1024 * 1024;

struct RotatingLogWriter {
    path: PathBuf,
    inner: std::sync::Mutex<Option<std::fs::File>>,
}

impl RotatingLogWriter {
    fn open(log_dir: &std::path::Path) -> Option<Self> {
        let _ = std::fs::create_dir_all(log_dir);
        let path = log_dir.join("daemon.log");
        let file = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .ok()?;
        Some(Self {
            path,
            inner: std::sync::Mutex::new(Some(file)),
        })
    }

    fn write_bytes(&self, buf: &[u8]) {
        use std::io::Write;
        let _ = std::io::stderr().write_all(buf);
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        if let Some(file) = guard.as_mut() {
            let _ = file.write_all(buf);
            if file
                .metadata()
                .is_ok_and(|meta| meta.len() >= MAX_LOG_BYTES)
            {
                *guard = None;
                let rotated = self.path.with_extension("log.1");
                let _ = std::fs::rename(&self.path, &rotated);
                *guard = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&self.path)
                    .ok();
            }
        }
    }
}

struct TeeLogHandle(Arc<RotatingLogWriter>);

impl std::io::Write for TeeLogHandle {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.write_bytes(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn log_level_from_env() -> tracing::Level {
    match std::env::var("RUST_LOG")
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
        .as_str()
    {
        "trace" => tracing::Level::TRACE,
        "debug" => tracing::Level::DEBUG,
        "warn" | "warning" => tracing::Level::WARN,
        "error" => tracing::Level::ERROR,
        _ => tracing::Level::INFO,
    }
}

/// Initialise `tracing_subscriber` (idempotent) : écrit sur `stderr` et, quand
/// `log_dir` est fourni, dans `<log_dir>/daemon.log` avec rotation à 5 Mo.
/// Respecte `RUST_LOG` (`trace|debug|info|warn|error`, `info` par défaut).
pub fn init_logging(log_dir: Option<&std::path::Path>) {
    let level = log_level_from_env();
    if let Some(writer) = log_dir.and_then(RotatingLogWriter::open) {
        let shared = Arc::new(writer);
        let _ = tracing_subscriber::fmt()
            .with_max_level(level)
            .with_ansi(false)
            .with_writer(move || TeeLogHandle(Arc::clone(&shared)))
            .try_init();
    } else {
        let _ = tracing_subscriber::fmt().with_max_level(level).try_init();
    }
}

/// Binds `bind` with a short retry window on `AddrInUse` so a relaunch right
/// after an update waits for the previous process to release the loopback port.
async fn bind_with_retry(bind: &str) -> Result<tokio::net::TcpListener, String> {
    const RETRY_DELAY: std::time::Duration = std::time::Duration::from_millis(250);
    const MAX_ATTEMPTS: usize = 40;
    for attempt in 1..=MAX_ATTEMPTS {
        match tokio::net::TcpListener::bind(bind).await {
            Ok(listener) => return Ok(listener),
            Err(error)
                if error.kind() == std::io::ErrorKind::AddrInUse && attempt < MAX_ATTEMPTS =>
            {
                if attempt == 1 {
                    tracing::warn!(
                        address = bind,
                        "port local encore occupé au redémarrage, nouvelle tentative en cours"
                    );
                }
                tokio::time::sleep(RETRY_DELAY).await;
            }
            Err(error) => return Err(format!("impossible d'écouter sur {bind} : {error}")),
        }
    }
    unreachable!()
}

/// Binds `bind` and serves the API until the process ends. Used by the daemon
/// and by the Tauri shell, which embeds the router in the app itself.
pub async fn serve(bind: &str, data_dir: PathBuf, tls: TlsOptions) -> Result<(), String> {
    init_logging(Some(&data_dir));
    let state = Arc::new(
        AppState::open(&data_dir, tls)
            .await
            .map_err(|error| format!("ouverture de {} : {error}", data_dir.display()))?,
    );
    let listener = bind_with_retry(bind).await?;
    tracing::info!(
        address = bind,
        data = %data_dir.display(),
        token_file = %data_dir.join(token::TOKEN_FILE).display(),
        "API mail à l'écoute"
    );
    let watch_state = Arc::clone(&state);
    tokio::spawn(async move {
        events::watch_all(&watch_state).await;
    });
    events::spawn_background_folder_sync(&state);
    backup::spawn_local_scheduler(Arc::clone(&state));
    axum::serve(listener, app(state))
        .await
        .map_err(|error| format!("serveur arrêté : {error}"))
}

#[cfg(test)]
mod tests {
    use super::bind_with_retry;

    #[tokio::test]
    async fn bind_with_retry_waits_for_port_release() {
        let holder = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind éphémère");
        let addr = holder.local_addr().expect("local_addr").to_string();
        let releaser = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(300)).await;
            drop(holder);
        });
        let listener = bind_with_retry(&addr)
            .await
            .expect("reprise du port après libération");
        releaser.await.expect("releaser");
        assert_eq!(listener.local_addr().expect("addr").to_string(), addr);
    }
}
