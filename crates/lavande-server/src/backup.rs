//! Routes `/api/backup/*` et sauvegarde automatique planifiée de `lavande-server`.
//!
//! Réutilise le format `LavandeBundle` et le chiffrement Argon2id + XChaCha20 de
//! `lavande-mail-api::backup`, et y intègre les tables propres à `server.db`
//! (`prefs`, `calendar_definitions`, `planning_tasks`, `planning_suggestions`,
//! `planning_events`).

use std::collections::HashSet;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Utc;
use serde_json::{json, Map, Value};

use lavande_mail_api::backup::{
    self, BackupFileInfo, BackupScope, BundleSource, BundledPlanning, ClientBackupData,
    ImportReport, LavandeBundle, MergeStrategy, PublicBackupSchedule,
};
use lavande_mail_api::dto::ApiJson;
use lavande_mail_api::error::ApiError;
use lavande_mail_api::events::Event;
use lavande_mail_api::routes::backup::{
    delete_file_for, download_file_for, get_schedule_for, list_files_for, load_archive_bytes,
    put_schedule_for, BundleRequest, ExportRequest, ImportBundleRequest, ImportRequest,
    InspectRequest, UpdateScheduleRequest, BACKUP_BODY_LIMIT,
};

use crate::db::{now_millis, now_seconds, store_error};
use crate::state::ServerState;

const SCHEDULER_TICK: Duration = Duration::from_secs(15 * 60);

/// Clés de préférences gérées côté serveur (`SERVER_FIELDS` dans `src/lib/prefs.tsx`).
const SERVER_PREF_KEYS: &[&str] = &[
    "pgpEncrypt",
    "pgpSign",
    "attachPublicKey",
    "calendarEnabled",
    "planningEnabled",
    "signatures",
    "pgpAccounts",
    "teamContext",
    "aiReplyEnabled",
    "summary",
    "aiTasks",
    "hiddenFolders",
    "folderOrder",
    "mergedFolders",
    "perimeters",
    "notifications",
];

/// Clés de préférences indexées par identifiant de compte, fusionnées clé par clé en mode Merge.
const PER_ACCOUNT_PREF_KEYS: &[&str] = &[
    "signatures",
    "pgpAccounts",
    "teamContext",
    "hiddenFolders",
    "folderOrder",
    "mergedFolders",
    "perimeters",
];

const VALID_TASK_STATES: [&str; 5] = ["todo", "doing", "waiting", "review", "done"];
const VALID_SUGGESTION_STATUSES: [&str; 3] = ["pending", "accepted", "dismissed"];

pub fn router() -> Router<Arc<ServerState>> {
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
        .layer(DefaultBodyLimit::max(BACKUP_BODY_LIMIT))
}

fn load_server_client_data(state: &ServerState) -> Result<ClientBackupData, ApiError> {
    let prefs = match state.db.prefs().map_err(store_error)? {
        Some(raw) => Some(serde_json::from_str(&raw).map_err(|error| {
            ApiError::internal("store", format!("préférences serveur illisibles : {error}"))
        })?),
        None => None,
    };

    let calendar_definitions = match state.db.calendar_definitions().map_err(store_error)? {
        Some(raw) => Some(serde_json::from_str::<Vec<Value>>(&raw).map_err(|error| {
            ApiError::internal(
                "store",
                format!("définitions d'agenda illisibles : {error}"),
            )
        })?),
        None => Some(Vec::new()),
    };

    let tasks = state
        .db
        .planning_tasks()
        .map_err(store_error)?
        .into_iter()
        .filter_map(|row| serde_json::from_str::<Value>(&row.payload).ok())
        .collect();

    let mut suggestions = Vec::new();
    for row in state.db.planning_suggestions().map_err(store_error)? {
        if let Ok(mut value) = serde_json::from_str::<Value>(&row.payload) {
            if let Some(obj) = value.as_object_mut() {
                obj.insert("status".to_string(), Value::String(row.status));
                if let Some(task_id) = row.task_id {
                    obj.insert("task_id".to_string(), Value::String(task_id));
                }
            }
            suggestions.push(value);
        }
    }

    let events = state
        .db
        .planning_events()
        .map_err(store_error)?
        .into_iter()
        .filter_map(|row| serde_json::from_str::<Value>(&row.payload).ok())
        .collect();

    Ok(ClientBackupData {
        prefs,
        llm: None,
        calendar_definitions,
        planning: Some(BundledPlanning {
            tasks,
            suggestions,
            events,
        }),
    })
}

pub async fn collect_server_bundle(
    state: &ServerState,
    scope: &BackupScope,
) -> Result<LavandeBundle, ApiError> {
    let server_data = load_server_client_data(state)?;
    backup::collect_daemon_bundle(&state.mail, scope, BundleSource::Server, Some(&server_data))
        .await
}

pub async fn apply_server_bundle(
    state: &Arc<ServerState>,
    bundle: &LavandeBundle,
    scope: &BackupScope,
    strategy: MergeStrategy,
) -> Result<ImportReport, ApiError> {
    let mut report = backup::apply_daemon_bundle(&state.mail, bundle, scope, strategy).await?;
    let now = now_seconds();

    // 1. Préférences dans `server.db`.
    if scope.prefs {
        if let Some(incoming_prefs) = bundle.sections.prefs.as_ref().and_then(Value::as_object) {
            let filtered = filter_server_prefs(incoming_prefs);
            if !filtered.is_empty() {
                let next = match strategy {
                    MergeStrategy::Replace => Value::Object(filtered),
                    MergeStrategy::Merge => {
                        let existing_map = match state.db.prefs().map_err(store_error)? {
                            Some(raw) => serde_json::from_str::<Value>(&raw)
                                .ok()
                                .and_then(|v| v.as_object().cloned())
                                .unwrap_or_default(),
                            None => Map::new(),
                        };
                        Value::Object(merge_server_prefs(existing_map, filtered))
                    }
                };
                state
                    .db
                    .set_prefs(&next.to_string(), now)
                    .map_err(store_error)?;
                report.prefs_imported = true;
                publish_event(&state.mail, "prefs-updated");
            }
            // Retourne les préférences d'affichage locales au client si présentes.
            let local_prefs = filter_client_only_prefs(incoming_prefs);
            if !local_prefs.is_empty() {
                report.client_restore = Some(ClientBackupData {
                    prefs: Some(Value::Object(local_prefs)),
                    ..ClientBackupData::default()
                });
            }
        }
    }

    // 2. Définitions d'agendas dans `server.db`.
    if scope.calendars {
        if let Some(bundled_cal) = &bundle.sections.calendars {
            if !bundled_cal.definitions.is_empty() || strategy == MergeStrategy::Replace {
                let (merged_defs, added) = match strategy {
                    MergeStrategy::Replace => {
                        let count = bundled_cal.definitions.len();
                        (bundled_cal.definitions.clone(), count)
                    }
                    MergeStrategy::Merge => {
                        let mut existing =
                            match state.db.calendar_definitions().map_err(store_error)? {
                                Some(raw) => {
                                    serde_json::from_str::<Vec<Value>>(&raw).unwrap_or_default()
                                }
                                None => Vec::new(),
                            };
                        let mut known_ids: HashSet<String> = existing
                            .iter()
                            .filter_map(|d| d.get("id").and_then(Value::as_str).map(str::to_string))
                            .collect();
                        let mut added = 0;
                        for def in &bundled_cal.definitions {
                            let Some(id) = def.get("id").and_then(Value::as_str) else {
                                continue;
                            };
                            if known_ids.insert(id.to_string()) {
                                existing.push(def.clone());
                                added += 1;
                            }
                        }
                        (existing, added)
                    }
                };
                let serialized = Value::Array(merged_defs).to_string();
                state
                    .db
                    .set_calendar_definitions(&serialized, now)
                    .map_err(store_error)?;
                report.calendar_definitions_imported = added;
                if added > 0 || strategy == MergeStrategy::Replace {
                    publish_event(&state.mail, "calendars-updated");
                }
            }
        }
    }

    // 3. Planification / Kanban (tâches, suggestions, événements locaux) dans `server.db`.
    if scope.planning {
        if let Some(planning) = &bundle.sections.planning {
            if strategy == MergeStrategy::Replace {
                state.db.clear_planning().map_err(store_error)?;
            }

            let existing_task_ids: HashSet<String> = if strategy == MergeStrategy::Merge {
                state
                    .db
                    .planning_tasks()
                    .map_err(store_error)?
                    .into_iter()
                    .filter_map(|row| {
                        serde_json::from_str::<Value>(&row.payload)
                            .ok()
                            .and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string))
                    })
                    .collect()
            } else {
                HashSet::new()
            };

            for task in &planning.tasks {
                let Some(id) = task
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                if strategy == MergeStrategy::Merge && existing_task_ids.contains(id) {
                    continue;
                }
                let task_state = task
                    .get("state")
                    .and_then(Value::as_str)
                    .filter(|s| VALID_TASK_STATES.contains(s))
                    .unwrap_or("todo");
                state
                    .db
                    .upsert_planning_task(id, &task.to_string(), task_state, now)
                    .map_err(store_error)?;
                report.planning_tasks_imported += 1;
            }

            for suggestion in &planning.suggestions {
                let Some(id) = suggestion
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                if strategy == MergeStrategy::Merge
                    && state
                        .db
                        .planning_suggestion(id)
                        .map_err(store_error)?
                        .is_some()
                {
                    continue;
                }
                let status = suggestion
                    .get("status")
                    .and_then(Value::as_str)
                    .filter(|s| VALID_SUGGESTION_STATUSES.contains(s))
                    .unwrap_or("pending");
                let task_id = suggestion.get("task_id").and_then(Value::as_str);
                let timestamp = suggestion
                    .get("timestamp")
                    .and_then(Value::as_i64)
                    .or_else(|| Some(now_millis()));
                state
                    .db
                    .upsert_planning_suggestion_full(
                        id,
                        &suggestion.to_string(),
                        status,
                        task_id,
                        timestamp,
                        now,
                    )
                    .map_err(store_error)?;
                report.planning_suggestions_imported += 1;
            }

            let existing_event_ids: HashSet<String> = if strategy == MergeStrategy::Merge {
                state
                    .db
                    .planning_events()
                    .map_err(store_error)?
                    .into_iter()
                    .filter_map(|row| {
                        serde_json::from_str::<Value>(&row.payload)
                            .ok()
                            .and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string))
                    })
                    .collect()
            } else {
                HashSet::new()
            };

            for event in &planning.events {
                let Some(id) = event
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                if strategy == MergeStrategy::Merge && existing_event_ids.contains(id) {
                    continue;
                }
                state
                    .db
                    .upsert_planning_event(id, &event.to_string(), now)
                    .map_err(store_error)?;
                report.planning_events_imported += 1;
            }

            if report.planning_tasks_imported > 0
                || report.planning_suggestions_imported > 0
                || report.planning_events_imported > 0
                || strategy == MergeStrategy::Replace
            {
                publish_event(&state.mail, "planning-updated");
            }
        }
    }

    Ok(report)
}

fn filter_server_prefs(map: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for &key in SERVER_PREF_KEYS {
        if let Some(val) = map.get(key) {
            out.insert(key.to_string(), val.clone());
        }
    }
    out
}

fn filter_client_only_prefs(map: &Map<String, Value>) -> Map<String, Value> {
    let mut out = Map::new();
    for (key, val) in map {
        if key == "llm" || key == "decision" || SERVER_PREF_KEYS.contains(&key.as_str()) {
            continue;
        }
        out.insert(key.clone(), val.clone());
    }
    out
}

fn merge_server_prefs(
    mut existing: Map<String, Value>,
    incoming: Map<String, Value>,
) -> Map<String, Value> {
    for (key, value) in incoming {
        if PER_ACCOUNT_PREF_KEYS.contains(&key.as_str()) {
            if let (Some(dst), Some(src)) = (
                existing.get_mut(&key).and_then(Value::as_object_mut),
                value.as_object(),
            ) {
                for (account_id, entry) in src {
                    dst.entry(account_id.clone())
                        .or_insert_with(|| entry.clone());
                }
                continue;
            }
        }
        if key == "notifications" {
            if let (Some(dst), Some(src)) = (
                existing.get_mut(&key).and_then(Value::as_object_mut),
                value.as_object(),
            ) {
                if let (Some(dst_accounts), Some(src_accounts)) = (
                    dst.get_mut("accounts").and_then(Value::as_object_mut),
                    src.get("accounts").and_then(Value::as_object),
                ) {
                    for (account_id, flag) in src_accounts {
                        dst_accounts
                            .entry(account_id.clone())
                            .or_insert_with(|| flag.clone());
                    }
                }
                continue;
            }
        }
        existing.entry(key).or_insert(value);
    }
    existing
}

fn publish_event(mail: &lavande_mail_api::state::AppState, kind: &'static str) {
    mail.events().publish(Event {
        kind,
        account_id: String::new(),
        folder_path: String::new(),
        report: None,
        new_mails: Vec::new(),
    });
}

// ---------------------------------------------------------------------------
// Handlers HTTP serveur
// ---------------------------------------------------------------------------

async fn inventory(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let server_data = load_server_client_data(&state)?;
    let inv =
        backup::daemon_inventory(&state.mail, BundleSource::Server, Some(&server_data)).await?;
    Ok(Json(serde_json::to_value(inv).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation inventaire : {error}"))
    })?))
}

async fn export_archive(
    State(state): State<Arc<ServerState>>,
    ApiJson(req): ApiJson<ExportRequest>,
) -> Result<Response, ApiError> {
    backup::validate_passphrase(&req.passphrase)?;
    let mut bundle = collect_server_bundle(&state, &req.scope).await?;
    // Fusionne d'éventuelles préférences d'affichage locales fournies par le client.
    if req.scope.prefs {
        if let Some(client_prefs) = req
            .client_data
            .as_ref()
            .and_then(|c| c.prefs.as_ref())
            .and_then(Value::as_object)
        {
            let client_only = filter_client_only_prefs(client_prefs);
            if !client_only.is_empty() {
                let mut merged = bundle
                    .sections
                    .prefs
                    .take()
                    .and_then(|v| v.as_object().cloned())
                    .unwrap_or_default();
                for (k, v) in client_only {
                    merged.entry(k).or_insert(v);
                }
                bundle.sections.prefs = Some(Value::Object(merged));
            }
        }
    }
    let passphrase = req.passphrase;
    let encrypted =
        tokio::task::spawn_blocking(move || backup::encrypt_bundle(&bundle, &passphrase))
            .await
            .map_err(|error| {
                ApiError::internal("backup", format!("tâche interrompue : {error}"))
            })??;

    let stamp = Utc::now().format("%Y%m%d-%H%M%S");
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

async fn export_bundle(
    State(state): State<Arc<ServerState>>,
    ApiJson(req): ApiJson<BundleRequest>,
) -> Result<Json<LavandeBundle>, ApiError> {
    let bundle = collect_server_bundle(&state, &req.scope).await?;
    Ok(Json(bundle))
}

async fn inspect_archive(
    State(state): State<Arc<ServerState>>,
    ApiJson(req): ApiJson<InspectRequest>,
) -> Result<Json<Value>, ApiError> {
    let bytes = load_archive_bytes(
        &state.mail,
        req.archive_base64.as_deref(),
        req.filename.as_deref(),
    )?;
    let passphrase = req.passphrase;
    let bundle = tokio::task::spawn_blocking(move || backup::decrypt_bundle(&bytes, &passphrase))
        .await
        .map_err(|error| ApiError::internal("backup", format!("tâche interrompue : {error}")))??;
    let inspection = backup::inspect_bundle(&state.mail, &bundle)?;
    Ok(Json(serde_json::to_value(inspection).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation inspection : {error}"))
    })?))
}

async fn import_archive(
    State(state): State<Arc<ServerState>>,
    ApiJson(req): ApiJson<ImportRequest>,
) -> Result<Json<Value>, ApiError> {
    let bytes = load_archive_bytes(
        &state.mail,
        req.archive_base64.as_deref(),
        req.filename.as_deref(),
    )?;
    let passphrase = req.passphrase;
    let bundle = tokio::task::spawn_blocking(move || backup::decrypt_bundle(&bytes, &passphrase))
        .await
        .map_err(|error| ApiError::internal("backup", format!("tâche interrompue : {error}")))??;
    let report = apply_server_bundle(&state, &bundle, &req.scope, req.strategy).await?;
    Ok(Json(serde_json::to_value(report).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation rapport : {error}"))
    })?))
}

async fn import_bundle(
    State(state): State<Arc<ServerState>>,
    ApiJson(req): ApiJson<ImportBundleRequest>,
) -> Result<Json<Value>, ApiError> {
    let report = apply_server_bundle(&state, &req.bundle, &req.scope, req.strategy).await?;
    Ok(Json(serde_json::to_value(report).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation rapport : {error}"))
    })?))
}

async fn get_schedule(
    State(state): State<Arc<ServerState>>,
) -> Result<Json<PublicBackupSchedule>, ApiError> {
    get_schedule_for(&state.mail).await
}

async fn put_schedule(
    State(state): State<Arc<ServerState>>,
    ApiJson(req): ApiJson<UpdateScheduleRequest>,
) -> Result<Json<PublicBackupSchedule>, ApiError> {
    put_schedule_for(&state.mail, req).await
}

async fn list_files(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    list_files_for(&state.mail)
}

async fn download_file(
    State(state): State<Arc<ServerState>>,
    Path(filename): Path<String>,
) -> Result<Response, ApiError> {
    download_file_for(&state.mail, &filename)
}

async fn delete_file(
    State(state): State<Arc<ServerState>>,
    Path(filename): Path<String>,
) -> Result<StatusCode, ApiError> {
    delete_file_for(&state.mail, &filename)
}

pub async fn run_server_scheduled_backup(
    state: &ServerState,
) -> Result<(BackupFileInfo, std::path::PathBuf), ApiError> {
    let mut config = backup::load_schedule(state.mail.backup_path())?;
    let passphrase = state.mail.backup_passphrase().await?.ok_or_else(|| {
        ApiError::conflict(
            "backup",
            "définis d'abord un mot de passe de sauvegarde automatique dans Réglages → Sauvegarde",
        )
    })?;
    let bundle = collect_server_bundle(state, &config.scope).await?;
    let encrypted =
        tokio::task::spawn_blocking(move || backup::encrypt_bundle(&bundle, &passphrase))
            .await
            .map_err(|error| {
                ApiError::internal("backup", format!("tâche interrompue : {error}"))
            })??;
    let dir = config.resolved_directory(state.mail.data_dir());
    let (info, path) = backup::write_scheduled_archive(&dir, &encrypted, config.retention)?;
    config.last_run_at = Some(info.created_at.clone());
    config.last_error = None;
    backup::save_schedule(state.mail.backup_path(), &config)?;
    Ok((info, path))
}

async fn run_now(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let (info, path) = run_server_scheduled_backup(&state).await?;
    Ok(Json(json!({
        "file": info,
        "path": path.to_string_lossy(),
    })))
}

/// Planificateur de sauvegarde automatique côté serveur : vérifie toutes les
/// 15 minutes si une sauvegarde chiffrée est due et applique la rotation.
pub fn spawn_scheduler(state: Arc<ServerState>) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(SCHEDULER_TICK);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        tokio::time::sleep(Duration::from_secs(60)).await;
        loop {
            if let Ok(config) = backup::load_schedule(state.mail.backup_path()) {
                if backup::is_backup_due(&config, Utc::now()) {
                    if let Err(error) = run_server_scheduled_backup(&state).await {
                        tracing::warn!(error = %error, "sauvegarde automatique serveur échouée");
                        let mut updated = config;
                        updated.last_error = Some(error.message().to_string());
                        let _ = backup::save_schedule(state.mail.backup_path(), &updated);
                    } else {
                        tracing::info!("sauvegarde automatique serveur terminée");
                    }
                }
            }
            ticker.tick().await;
        }
    });
}
