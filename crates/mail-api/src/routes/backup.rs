//! Routes `/api/backup/*` du démon local (`lavande-maild` / coquille Tauri).
//!
//! Sur `lavande-server`, un routeur homologue étend ces mêmes contrats avec les
//! données de `server.db` (planification, définitions d'agendas, préférences).

use std::fs;
use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};

use crate::backup::{
    self, BackupScheduleConfig, BackupScope, BundleSource, ClientBackupData, ClientLlmData,
    LavandeBundle, MergeStrategy, PublicBackupSchedule,
};
use crate::dto::ApiJson;
use crate::error::ApiError;
use crate::state::AppState;

/// Plafond des corps de sauvegarde (2 Gio sur 64 bits, 512 Mio sur 32 bits)
/// pour autoriser les archives contenant un gros cache de mails.
#[cfg(target_pointer_width = "64")]
pub const BACKUP_BODY_LIMIT: usize = 2 * 1024 * 1024 * 1024;
#[cfg(not(target_pointer_width = "64"))]
pub const BACKUP_BODY_LIMIT: usize = 512 * 1024 * 1024;

#[derive(Deserialize)]
pub struct ExportRequest {
    pub passphrase: String,
    #[serde(default)]
    pub scope: BackupScope,
    #[serde(default)]
    pub client_data: Option<ClientBackupData>,
}

#[derive(Deserialize)]
pub struct BundleRequest {
    #[serde(default)]
    pub scope: BackupScope,
    #[serde(default)]
    pub client_data: Option<ClientBackupData>,
}

#[derive(Deserialize)]
pub struct InspectRequest {
    pub passphrase: String,
    #[serde(default)]
    pub archive_base64: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
}

#[derive(Deserialize)]
pub struct ImportRequest {
    pub passphrase: String,
    #[serde(default)]
    pub archive_base64: Option<String>,
    #[serde(default)]
    pub filename: Option<String>,
    #[serde(default)]
    pub scope: BackupScope,
    #[serde(default)]
    pub strategy: MergeStrategy,
}

#[derive(Deserialize)]
pub struct ImportBundleRequest {
    pub bundle: LavandeBundle,
    #[serde(default)]
    pub scope: BackupScope,
    #[serde(default)]
    pub strategy: MergeStrategy,
}

#[derive(Deserialize)]
pub struct UpdateScheduleRequest {
    pub config: BackupScheduleConfig,
    #[serde(default)]
    pub passphrase: Option<String>,
    #[serde(default)]
    pub clear_passphrase: bool,
}

#[derive(Deserialize, Default)]
pub struct RunBackupRequest {
    #[serde(default)]
    pub client_data: Option<ClientBackupData>,
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/backup/inventory", get(inventory))
        .route("/api/backup/export", post(export_archive))
        .route("/api/backup/bundle", post(export_bundle))
        .route("/api/backup/inspect", post(inspect_archive))
        .route("/api/backup/import", post(import_archive))
        .route("/api/backup/import-bundle", post(import_bundle))
        .route("/api/backup/schedule", get(get_schedule).put(put_schedule))
        .route("/api/backup/files", get(list_files))
        .route(
            "/api/backup/files/{filename}",
            get(download_file).delete(delete_file),
        )
        .route("/api/backup/run", post(run_now))
        .route("/api/backup/client-snapshot", put(put_client_snapshot))
        .layer(DefaultBodyLimit::max(BACKUP_BODY_LIMIT))
}

async fn inventory(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    let snapshot = backup::load_client_snapshot(state.client_snapshot_path())?;
    let inv = backup::daemon_inventory(&state, BundleSource::Local, snapshot.as_ref()).await?;
    Ok(Json(serde_json::to_value(inv).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation inventaire : {error}"))
    })?))
}

pub async fn encrypt_archive_response(
    bundle: LavandeBundle,
    passphrase: String,
) -> Result<Response, ApiError> {
    let encrypted =
        tokio::task::spawn_blocking(move || backup::encrypt_bundle(&bundle, &passphrase))
            .await
            .map_err(|error| {
                ApiError::internal("backup", format!("tâche interrompue : {error}"))
            })??;
    let stamp = chrono::Utc::now().format("%Y%m%d-%H%M%S");
    let filename = format!("lavande-backup-{stamp}{}", backup::ARCHIVE_EXTENSION);
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{filename}\""),
            ),
        ],
        encrypted,
    )
        .into_response())
}

pub async fn decrypt_archive_request(
    state: &AppState,
    archive_base64: Option<&str>,
    filename: Option<&str>,
    passphrase: String,
) -> Result<LavandeBundle, ApiError> {
    let bytes = load_archive_bytes(state, archive_base64, filename)?;
    tokio::task::spawn_blocking(move || backup::decrypt_bundle(&bytes, &passphrase))
        .await
        .map_err(|error| ApiError::internal("backup", format!("tâche interrompue : {error}")))?
}

async fn export_archive(
    State(state): State<Arc<AppState>>,
    ApiJson(req): ApiJson<ExportRequest>,
) -> Result<Response, ApiError> {
    backup::validate_passphrase(&req.passphrase)?;
    let stored_snapshot = match &req.client_data {
        Some(data) => Some(data.clone()),
        None => backup::load_client_snapshot(state.client_snapshot_path())?,
    };
    let bundle = backup::collect_daemon_bundle(
        &state,
        &req.scope,
        BundleSource::Local,
        stored_snapshot.as_ref(),
    )
    .await?;
    encrypt_archive_response(bundle, req.passphrase).await
}

async fn export_bundle(
    State(state): State<Arc<AppState>>,
    ApiJson(req): ApiJson<BundleRequest>,
) -> Result<Json<LavandeBundle>, ApiError> {
    let stored_snapshot = match &req.client_data {
        Some(data) => Some(data.clone()),
        None => backup::load_client_snapshot(state.client_snapshot_path())?,
    };
    let bundle = backup::collect_daemon_bundle(
        &state,
        &req.scope,
        BundleSource::Local,
        stored_snapshot.as_ref(),
    )
    .await?;
    Ok(Json(bundle))
}

pub fn load_archive_bytes(
    state: &AppState,
    archive_base64: Option<&str>,
    filename: Option<&str>,
) -> Result<Vec<u8>, ApiError> {
    if let Some(b64) = archive_base64.filter(|s| !s.trim().is_empty()) {
        return base64::engine::general_purpose::STANDARD
            .decode(b64.trim())
            .map_err(|error| {
                ApiError::bad_request("backup", format!("archive base64 illisible : {error}"))
            });
    }
    if let Some(name) = filename.filter(|s| !s.trim().is_empty()) {
        let safe = backup::validate_backup_filename(name)?;
        let schedule = backup::load_schedule(state.backup_path())?;
        let path = schedule.resolved_directory(state.data_dir()).join(safe);
        return fs::read(&path).map_err(|error| {
            if error.kind() == std::io::ErrorKind::NotFound {
                ApiError::not_found(format!("sauvegarde « {name} » introuvable"))
            } else {
                ApiError::internal("backup", format!("lecture de la sauvegarde : {error}"))
            }
        });
    }
    Err(ApiError::bad_request(
        "backup",
        "fournis une archive (« archive_base64 ») ou un nom de sauvegarde (« filename »)",
    ))
}

async fn inspect_archive(
    State(state): State<Arc<AppState>>,
    ApiJson(req): ApiJson<InspectRequest>,
) -> Result<Json<Value>, ApiError> {
    let bundle = decrypt_archive_request(
        &state,
        req.archive_base64.as_deref(),
        req.filename.as_deref(),
        req.passphrase,
    )
    .await?;
    let inspection = backup::inspect_bundle(&state, &bundle)?;
    Ok(Json(serde_json::to_value(inspection).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation inspection : {error}"))
    })?))
}

async fn import_archive(
    State(state): State<Arc<AppState>>,
    ApiJson(req): ApiJson<ImportRequest>,
) -> Result<Json<Value>, ApiError> {
    let bundle = decrypt_archive_request(
        &state,
        req.archive_base64.as_deref(),
        req.filename.as_deref(),
        req.passphrase,
    )
    .await?;
    apply_local_import(&state, &bundle, &req.scope, req.strategy).await
}

async fn import_bundle(
    State(state): State<Arc<AppState>>,
    ApiJson(req): ApiJson<ImportBundleRequest>,
) -> Result<Json<Value>, ApiError> {
    apply_local_import(&state, &req.bundle, &req.scope, req.strategy).await
}

async fn apply_local_import(
    state: &Arc<AppState>,
    bundle: &LavandeBundle,
    scope: &BackupScope,
    strategy: MergeStrategy,
) -> Result<Json<Value>, ApiError> {
    let mut report = backup::apply_daemon_bundle(state, bundle, scope, strategy).await?;
    let mut client_restore = ClientBackupData::default();
    let mut has_client_restore = false;

    if scope.prefs {
        if let Some(prefs) = &bundle.sections.prefs {
            client_restore.prefs = Some(prefs.clone());
            report.prefs_imported = true;
            has_client_restore = true;
        }
    }
    if scope.llm {
        if let Some(bundled_llm) = &bundle.sections.llm {
            client_restore.llm = Some(ClientLlmData {
                config: bundled_llm.config.clone(),
                api_key: bundled_llm.api_key.clone(),
            });
            has_client_restore = true;
        }
    }
    if scope.calendars {
        if let Some(cal) = &bundle.sections.calendars {
            if !cal.definitions.is_empty() {
                client_restore.calendar_definitions = Some(cal.definitions.clone());
                report.calendar_definitions_imported = cal.definitions.len();
                has_client_restore = true;
            }
        }
    }
    if scope.planning {
        if let Some(planning) = &bundle.sections.planning {
            report.planning_tasks_imported = planning.tasks.len();
            report.planning_suggestions_imported = planning.suggestions.len();
            report.planning_events_imported = planning.events.len();
            client_restore.planning = Some(planning.clone());
            has_client_restore = true;
        }
    }
    if has_client_restore {
        report.client_restore = Some(client_restore);
    }

    Ok(Json(serde_json::to_value(report).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation rapport : {error}"))
    })?))
}

pub async fn get_schedule_for(state: &AppState) -> Result<Json<PublicBackupSchedule>, ApiError> {
    let config = backup::load_schedule(state.backup_path())?;
    let has_passphrase = state.backup_passphrase().await?.is_some();
    let resolved_directory = config
        .resolved_directory(state.data_dir())
        .to_string_lossy()
        .into_owned();
    Ok(Json(PublicBackupSchedule {
        config,
        has_passphrase,
        resolved_directory,
    }))
}

pub async fn put_schedule_for(
    state: &AppState,
    req: UpdateScheduleRequest,
) -> Result<Json<PublicBackupSchedule>, ApiError> {
    let new_passphrase = if req.clear_passphrase {
        None
    } else {
        match req
            .passphrase
            .as_deref()
            .filter(|passphrase| !passphrase.is_empty())
        {
            Some(passphrase) => {
                backup::validate_passphrase(passphrase)?;
                Some(passphrase.to_string())
            }
            None => None,
        }
    };
    let has_passphrase = match (&new_passphrase, req.clear_passphrase) {
        (_, true) => false,
        (Some(_), false) => true,
        (None, false) => state.backup_passphrase().await?.is_some(),
    };
    let mut normalized = req.config.normalized();
    if normalized.enabled && !has_passphrase {
        return Err(ApiError::bad_request(
            "backup",
            "un mot de passe d'au moins 8 caractères est requis pour activer la sauvegarde automatique",
        ));
    }
    if req.clear_passphrase {
        state.remove_backup_passphrase().await?;
    } else if let Some(passphrase) = new_passphrase.as_deref() {
        state.set_backup_passphrase(passphrase).await?;
    }
    // Conserve l'horodatage de dernière exécution si l'appelant ne l'a pas réinitialisé.
    let previous = backup::load_schedule(state.backup_path())?;
    if normalized.last_run_at.is_none() {
        normalized.last_run_at = previous.last_run_at;
    }
    backup::save_schedule(state.backup_path(), &normalized)?;
    let resolved_directory = normalized
        .resolved_directory(state.data_dir())
        .to_string_lossy()
        .into_owned();
    Ok(Json(PublicBackupSchedule {
        config: normalized,
        has_passphrase,
        resolved_directory,
    }))
}

async fn get_schedule(
    State(state): State<Arc<AppState>>,
) -> Result<Json<PublicBackupSchedule>, ApiError> {
    get_schedule_for(&state).await
}

async fn put_schedule(
    State(state): State<Arc<AppState>>,
    ApiJson(req): ApiJson<UpdateScheduleRequest>,
) -> Result<Json<PublicBackupSchedule>, ApiError> {
    put_schedule_for(&state, req).await
}

pub fn list_files_for(state: &AppState) -> Result<Json<Value>, ApiError> {
    let config = backup::load_schedule(state.backup_path())?;
    let dir = config.resolved_directory(state.data_dir());
    let files = backup::list_backup_files(&dir)?;
    Ok(Json(json!({
        "directory": dir.to_string_lossy(),
        "files": files,
    })))
}

pub fn download_file_for(state: &AppState, filename: &str) -> Result<Response, ApiError> {
    let safe = backup::validate_backup_filename(filename)?;
    let config = backup::load_schedule(state.backup_path())?;
    let path = config.resolved_directory(state.data_dir()).join(&safe);
    let bytes = fs::read(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            ApiError::not_found(format!("sauvegarde « {safe} » introuvable"))
        } else {
            ApiError::internal("backup", format!("lecture de {safe} : {error}"))
        }
    })?;
    Ok((
        StatusCode::OK,
        [
            (header::CONTENT_TYPE, "application/octet-stream".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{safe}\""),
            ),
        ],
        bytes,
    )
        .into_response())
}

pub fn delete_file_for(state: &AppState, filename: &str) -> Result<StatusCode, ApiError> {
    let safe = backup::validate_backup_filename(filename)?;
    let config = backup::load_schedule(state.backup_path())?;
    let path = config.resolved_directory(state.data_dir()).join(&safe);
    fs::remove_file(&path).map_err(|error| {
        if error.kind() == std::io::ErrorKind::NotFound {
            ApiError::not_found(format!("sauvegarde « {safe} » introuvable"))
        } else {
            ApiError::internal("backup", format!("suppression de {safe} : {error}"))
        }
    })?;
    Ok(StatusCode::NO_CONTENT)
}

async fn list_files(State(state): State<Arc<AppState>>) -> Result<Json<Value>, ApiError> {
    list_files_for(&state)
}

async fn download_file(
    State(state): State<Arc<AppState>>,
    Path(filename): Path<String>,
) -> Result<Response, ApiError> {
    download_file_for(&state, &filename)
}

async fn delete_file(
    State(state): State<Arc<AppState>>,
    Path(filename): Path<String>,
) -> Result<StatusCode, ApiError> {
    delete_file_for(&state, &filename)
}

async fn run_now(
    State(state): State<Arc<AppState>>,
    body: Option<Json<RunBackupRequest>>,
) -> Result<Json<Value>, ApiError> {
    let client_override = body.and_then(|Json(req)| req.client_data);
    let (info, path) = backup::run_local_scheduled_backup(&state, client_override.as_ref()).await?;
    Ok(Json(json!({
        "file": info,
        "path": path.to_string_lossy(),
    })))
}

async fn put_client_snapshot(
    State(state): State<Arc<AppState>>,
    ApiJson(snapshot): ApiJson<ClientBackupData>,
) -> Result<StatusCode, ApiError> {
    // Si une clé API LLM locale est fournie et que le coffre local n'en détient pas
    // encore (ou que le fournisseur change), on la range dans le coffre sécurisé
    // et jamais dans le fichier JSON.
    if let Some(ref client_llm) = snapshot.llm {
        let normalized = client_llm.config.clone().normalized();
        if !normalized.model.is_empty() || !normalized.endpoint.is_empty() {
            crate::llm::save_config(state.llm_path(), &normalized)?;
        }
        if let Some(key) = client_llm
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|k| !k.is_empty())
        {
            crate::llm::set_api_key(&state, key).await?;
        }
    }
    backup::save_client_snapshot(state.client_snapshot_path(), snapshot)?;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::SecretBackend;
    use lavande_mail::tls::TlsOptions;

    async fn state() -> (tempfile::TempDir, AppState) {
        let directory = tempfile::tempdir().expect("répertoire temporaire");
        let state = AppState::open_with(
            directory.path(),
            TlsOptions::default(),
            Default::default(),
            SecretBackend::File,
        )
        .await
        .expect("état");
        (directory, state)
    }

    #[tokio::test]
    async fn a_refused_schedule_keeps_the_stored_passphrase() {
        let (_directory, state) = state().await;
        state
            .set_backup_passphrase("ancien-mot-de-passe")
            .await
            .expect("mot de passe");

        let error = put_schedule_for(
            &state,
            UpdateScheduleRequest {
                config: BackupScheduleConfig {
                    enabled: true,
                    ..Default::default()
                },
                passphrase: None,
                clear_passphrase: true,
            },
        )
        .await
        .expect_err("refus attendu");

        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            state.backup_passphrase().await.expect("coffre"),
            Some("ancien-mot-de-passe".to_string())
        );
        assert!(
            !backup::load_schedule(state.backup_path())
                .expect("planning")
                .enabled
        );
    }

    #[tokio::test]
    async fn a_new_passphrase_lets_the_schedule_be_enabled() {
        let (_directory, state) = state().await;
        let schedule = put_schedule_for(
            &state,
            UpdateScheduleRequest {
                config: BackupScheduleConfig {
                    enabled: true,
                    ..Default::default()
                },
                passphrase: Some("nouveau-mot-de-passe".to_string()),
                clear_passphrase: false,
            },
        )
        .await
        .expect("planning");
        assert!(schedule.0.has_passphrase);
        assert!(schedule.0.config.enabled);
    }
}
