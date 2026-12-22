//! `/api/accounts`: listing, connection-tested creation, renaming, deletion,
//! folders, and the local purge of one folder.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{delete, get, patch, post};
use axum::{Json, Router};
use lavande_mail::config::{AccountConfig, AuthConfig};
use lavande_mail::imap;
use lavande_mail::model::{Folder, FolderRole};

use crate::config_file::{StoredAccount, StoredAuth};
use crate::dto::{
    AccountSummary, AiFoldersRequest, ApiJson, PgpEnabledRequest, RenameRequest,
    SyncFoldersRequest, UpdatePasswordRequest,
};
use crate::error::ApiError;
use crate::events::Event;
use crate::state::AppState;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/accounts", get(list).post(add))
        .route("/api/accounts/preview", post(preview))
        .route("/api/accounts/{id}", delete(remove).patch(rename))
        .route("/api/accounts/{id}/password", patch(update_password))
        .route("/api/accounts/{id}/sync-folders", patch(set_sync_folders))
        .route("/api/accounts/{id}/ai-folders", patch(set_ai_folders))
        .route("/api/accounts/{id}/pgp", patch(set_pgp))
        .route("/api/accounts/{id}/folders", get(folders))
        .route("/api/accounts/{id}/folders/{path}", delete(delete_folder))
        .route("/api/accounts/{id}/folders/{path}/local", delete(desync))
}

async fn list(State(state): State<Arc<AppState>>) -> Result<Json<Vec<AccountSummary>>, ApiError> {
    let accounts = state.stored_accounts()?;
    let mut summaries = Vec::with_capacity(accounts.len());
    for config in &accounts {
        let folders = state.store().list_folders(&config.id)?.len();
        let pgp = state.store().pgp_enabled(&config.id)?;
        summaries.push(AccountSummary::new(config, folders, pgp));
    }
    Ok(Json(summaries))
}

async fn add(
    State(state): State<Arc<AppState>>,
    ApiJson(mut config): ApiJson<AccountConfig>,
) -> Result<(StatusCode, Json<AccountSummary>), ApiError> {
    config.validate()?;
    if state
        .stored_accounts()?
        .iter()
        .any(|known| known.id == config.id)
    {
        return Err(ApiError::conflict(
            "config",
            format!(
                "le compte « {} » est déjà connecté sur cet appareil ; retire-le dans \
                 Réglages → Comptes avant de le reconfigurer",
                config.id
            ),
        ));
    }

    let folders = probe(&state, &config).await?;
    let paths = folder_paths(&folders);
    config.synced_folders = selected_folders(config.synced_folders.take(), &paths)?;
    config.ai_folders = selected_folders(config.ai_folders.take(), &paths)?;
    state.add_account(&config, &folders).await?;
    if crate::events::inbox_synced(config.synced_folders.as_deref()) {
        crate::events::watch_account(&state, config.clone());
    }
    state.events().publish(Event::accounts_updated(&config.id));
    tracing::info!(account = %config.id, folders = folders.len(), "compte ajouté");
    Ok((
        StatusCode::CREATED,
        Json(AccountSummary::new(
            &StoredAccount::from_config(&config),
            folders.len(),
            state.store().pgp_enabled(&config.id)?,
        )),
    ))
}

/// The folders a server holds for these credentials, with their hierarchy
/// delimiter: the account is not created, nothing is stored.
async fn preview(
    State(state): State<Arc<AppState>>,
    ApiJson(config): ApiJson<AccountConfig>,
) -> Result<Json<Vec<Folder>>, ApiError> {
    config.validate()?;
    let folders = probe(&state, &config).await?;
    tracing::info!(account = %config.id, folders = folders.len(), "dossiers prévisualisés");
    Ok(Json(folders))
}

/// The connection test: nothing is stored unless the server answers.
async fn probe(state: &AppState, config: &AccountConfig) -> Result<Vec<Folder>, ApiError> {
    let mut session = imap::connect_probe(config, state.tls()).await?;
    let folders = imap::list_folders(&mut session, &config.id).await?;
    if let Err(error) = session.logout().await {
        tracing::debug!(error = %error, "fermeture de la session imap");
    }
    Ok(folders)
}

async fn remove(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<StatusCode, ApiError> {
    let known = state.remove_account(&id).await?;
    let deleted = state.store().delete_account(&id)?;
    if !known && deleted == 0 {
        return Err(ApiError::not_found(format!("compte « {id} » inconnu")));
    }
    // Le compte est bien parti : son veilleur IDLE n'a plus rien à surveiller.
    crate::events::unwatch(&state, &id);
    state.events().publish(Event::accounts_updated(&id));
    tracing::info!(account = %id, rows = deleted, "compte supprimé");
    Ok(StatusCode::NO_CONTENT)
}

async fn folders(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<Folder>>, ApiError> {
    state.ensure_account(&id)?;
    Ok(Json(state.store().list_folders(&id)?))
}

fn folder_paths(folders: &[Folder]) -> Vec<String> {
    folders.iter().map(|folder| folder.path.clone()).collect()
}

/// Normalises a requested selection: trimmed, deduplicated, and refused when it
/// names a folder the server does not hold — a typo would otherwise sync
/// nothing without a word.
fn selected_folders(
    requested: Option<Vec<String>>,
    known: &[String],
) -> Result<Option<Vec<String>>, ApiError> {
    let Some(paths) = requested else {
        return Ok(None);
    };
    let mut kept: Vec<String> = Vec::with_capacity(paths.len());
    for path in paths {
        let path = path.trim().to_string();
        if path.is_empty() {
            continue;
        }
        if !known.contains(&path) {
            return Err(ApiError::bad_request(
                "config",
                format!("dossier « {path} » inconnu pour ce compte"),
            ));
        }
        if !kept.contains(&path) {
            kept.push(path);
        }
    }
    Ok(Some(kept))
}

/// Changes the label of an account and nothing else.
async fn rename(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<RenameRequest>,
) -> Result<Json<AccountSummary>, ApiError> {
    let label = request.label.trim();
    if label.is_empty() {
        return Err(ApiError::bad_request(
            "config",
            "le libellé du compte ne peut pas être vide",
        ));
    }
    let renamed = state.rename_account(&id, label).await?;
    state.events().publish(Event::accounts_updated(&id));
    let folders = state.store().list_folders(&id)?.len();
    tracing::info!(account = %id, label, "compte renommé");
    Ok(Json(AccountSummary::new(
        &renamed,
        folders,
        state.store().pgp_enabled(&id)?,
    )))
}

/// Met à jour le mot de passe (et éventuellement l'identifiant) d'un compte
/// existant sans perdre ni l'historique local ni les réglages. La connexion
/// IMAP est vérifiée avant d'écrire dans le coffre pour qu'une faute de frappe
/// ne remplace jamais un secret valide.
async fn update_password(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<UpdatePasswordRequest>,
) -> Result<Json<AccountSummary>, ApiError> {
    if request.password.is_empty() {
        return Err(ApiError::bad_request(
            "config",
            "le mot de passe ne peut pas être vide",
        ));
    }
    let stored = state.stored_account(&id)?;
    if !matches!(stored.auth, StoredAuth::Password { .. }) {
        return Err(ApiError::bad_request(
            "config",
            "ce compte utilise OAuth2 : utilise la reconnexion plutôt qu'un mot de passe",
        ));
    }
    let username = request
        .username
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| stored.username.clone());
    let candidate = AccountConfig {
        id: stored.id.clone(),
        label: stored.label.clone(),
        email: stored.email.clone(),
        username: username.clone(),
        imap: stored.imap.clone(),
        smtp: stored.smtp.clone(),
        auth: AuthConfig::Password {
            password: request.password.clone(),
        },
        synced_folders: stored.synced_folders.clone(),
        ai_folders: stored.ai_folders.clone(),
    };
    candidate.validate()?;

    let mut session = imap::connect_with(&candidate, state.tls()).await?;
    if let Err(error) = session.logout().await {
        tracing::debug!(error = %error, "fermeture de la session imap (test mot de passe)");
    }

    let updated = state
        .update_account_password(&id, &request.password, Some(username.as_str()))
        .await?;
    crate::events::unwatch(&state, &id);
    crate::events::watch_account(&state, candidate);
    state.events().publish(Event::accounts_updated(&id));
    let folders = state.store().list_folders(&id)?.len();
    tracing::info!(account = %id, "mot de passe du compte mis à jour");
    Ok(Json(AccountSummary::new(
        &updated,
        folders,
        state.store().pgp_enabled(&id)?,
    )))
}

/// Selects the folders the account syncs by itself. `folders: null` restores
/// the default (every discovered folder), `[]` syncs none.
async fn set_sync_folders(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<SyncFoldersRequest>,
) -> Result<Json<AccountSummary>, ApiError> {
    state.ensure_account(&id)?;
    let known = folder_paths(&state.store().list_folders(&id)?);
    let selected = selected_folders(request.folders, &known)?;
    let updated = state.update_sync_folders(&id, selected).await?;
    if !crate::events::inbox_synced(updated.synced_folders.as_deref()) {
        crate::events::unwatch(&state, &id);
    } else if !updated.needs_reauth {
        if let Ok(config) = state.account(&id).await {
            crate::events::watch_account(&state, config);
        }
    }
    let folders = known.len();
    tracing::info!(
        account = %id,
        selection = updated.synced_folders.as_ref().map_or(-1, |paths| paths.len() as i64),
        "dossiers synchronisés choisis"
    );
    Ok(Json(AccountSummary::new(
        &updated,
        folders,
        state.store().pgp_enabled(&id)?,
    )))
}

/// Selects the folders that feed the AI analysis of the account. `folders:
/// null` restores the default (the reception: INBOX and personal folders),
/// `[]` analyses none.
async fn set_ai_folders(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<AiFoldersRequest>,
) -> Result<Json<AccountSummary>, ApiError> {
    state.ensure_account(&id)?;
    let known = folder_paths(&state.store().list_folders(&id)?);
    let selected = selected_folders(request.folders, &known)?;
    let updated = state.update_ai_folders(&id, selected).await?;
    let folders = known.len();
    tracing::info!(
        account = %id,
        selection = updated.ai_folders.as_ref().map_or(-1, |paths| paths.len() as i64),
        "dossiers d'analyse choisis"
    );
    Ok(Json(AccountSummary::new(
        &updated,
        folders,
        state.store().pgp_enabled(&id)?,
    )))
}

/// Ouvre ou ferme l'interrupteur PGP du compte : fermé, le démon ne déchiffre
/// plus rien pour lui, et ce qui avait été déchiffré de messages chiffrés est
/// effacé de la base (le corps revient sur demande une fois l'interrupteur
/// rouvert).
async fn set_pgp(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<PgpEnabledRequest>,
) -> Result<Json<AccountSummary>, ApiError> {
    let account = state.stored_account(&id)?;
    state.set_pgp_enabled(&account, request.enabled)?;
    let closed = if request.enabled {
        0
    } else {
        state.store().close_encrypted_bodies(&id)?
    };
    let folders = state.store().list_folders(&id)?.len();
    tracing::info!(
        account = %id,
        pgp = request.enabled,
        messages = closed,
        "interrupteur pgp"
    );
    Ok(Json(AccountSummary::new(
        &account,
        folders,
        state.store().pgp_enabled(&id)?,
    )))
}

/// Forgets what is stored locally for one folder; the server is left alone.
async fn desync(
    Path((id, path)): Path<(String, String)>,
    State(state): State<Arc<AppState>>,
) -> Result<StatusCode, ApiError> {
    state.ensure_account(&id)?;
    if state.store().get_folder(&id, &path)?.is_none() {
        return Err(ApiError::not_found(format!("dossier « {path} » inconnu")));
    }
    let dropped = state.store().reset_folder(&id, &path)?;
    tracing::info!(account = %id, folder = %path, messages = dropped, "dossier désynchronisé");
    Ok(StatusCode::NO_CONTENT)
}

/// Deletes one custom folder on the server, then locally. The local rows are
/// only dropped once the server accepted: a refused `DELETE` leaves the store
/// untouched. Folders holding a role are never candidates.
async fn delete_folder(
    Path((id, path)): Path<(String, String)>,
    State(state): State<Arc<AppState>>,
) -> Result<StatusCode, ApiError> {
    state.ensure_account(&id)?;
    let folder = state
        .store()
        .get_folder(&id, &path)?
        .ok_or_else(|| ApiError::not_found(format!("dossier « {path} » inconnu")))?;
    if folder.role != FolderRole::Other {
        return Err(ApiError::bad_request(
            "config",
            format!(
                "le dossier « {path} » tient le rôle {} : il ne peut pas être supprimé",
                folder.role.as_str()
            ),
        ));
    }
    let config = state.account(&id).await?;
    let mut session = imap::connect_with(&config, state.tls()).await?;
    let removed = imap::delete_folder(&mut session, &path).await;
    if let Err(error) = session.logout().await {
        tracing::debug!(error = %error, "fermeture de la session imap");
    }
    removed?;
    let dropped = state.store().delete_folder(&id, &path)?;
    tracing::info!(account = %id, folder = %path, messages = dropped, "dossier supprimé");
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::{selected_folders, StatusCode};

    fn known() -> Vec<String> {
        vec!["INBOX".to_string(), "Archive".to_string()]
    }

    #[test]
    fn no_selection_keeps_the_default() {
        assert_eq!(selected_folders(None, &known()).expect("choix"), None);
    }

    #[test]
    fn a_selection_is_trimmed_and_deduplicated() {
        let asked = vec![
            " Archive ".to_string(),
            "INBOX".to_string(),
            "Archive".to_string(),
            String::new(),
        ];
        assert_eq!(
            selected_folders(Some(asked), &known()).expect("choix"),
            Some(vec!["Archive".to_string(), "INBOX".to_string()])
        );
    }

    #[test]
    fn an_empty_selection_syncs_nothing() {
        assert_eq!(
            selected_folders(Some(Vec::new()), &known()).expect("choix"),
            Some(Vec::new())
        );
    }

    #[test]
    fn an_unknown_folder_is_refused() {
        let refused =
            selected_folders(Some(vec!["Fantome".to_string()]), &known()).expect_err("refus");
        assert_eq!(refused.status(), StatusCode::BAD_REQUEST);
    }

    /// Renommer un compte est une mutation de la liste : le flux doit l'annoncer
    /// sans qu'aucun dossier ne bouge, pour que le front relise ses comptes.
    #[tokio::test]
    async fn renaming_an_account_is_announced_on_the_stream() {
        use super::{rename, RenameRequest};
        use crate::discovery::DiscoveryEndpoints;
        use crate::dto::ApiJson;
        use crate::secrets::SecretBackend;
        use crate::state::AppState;
        use axum::extract::{Path, State};
        use lavande_mail::config::{AccountConfig, AuthConfig, Encryption, Endpoint};
        use lavande_mail::tls::TlsOptions;
        use std::sync::Arc;

        let dir = tempfile::tempdir().expect("tempdir");
        let state = Arc::new(
            AppState::open_with(
                dir.path(),
                TlsOptions::default(),
                DiscoveryEndpoints::default(),
                SecretBackend::File,
            )
            .await
            .expect("état"),
        );
        let endpoint = Endpoint {
            host: "imap.lavande.fr".to_string(),
            port: 993,
            encryption: Encryption::Tls,
        };
        let config = AccountConfig {
            id: "perso".to_string(),
            label: "Perso".to_string(),
            email: "roman@lavande.fr".to_string(),
            username: "roman@lavande.fr".to_string(),
            imap: endpoint.clone(),
            smtp: Endpoint {
                port: 465,
                ..endpoint
            },
            auth: AuthConfig::Password {
                password: "secret".to_string(),
            },
            synced_folders: None,
            ai_folders: None,
        };
        state.add_account(&config, &[]).await.expect("compte");
        let mut receiver = state.events().subscribe();

        let renamed = rename(
            Path("perso".to_string()),
            State(Arc::clone(&state)),
            ApiJson(RenameRequest {
                label: "Pro".to_string(),
            }),
        )
        .await
        .expect("renommage");
        assert_eq!(renamed.label, "Pro");

        let (_, event) = receiver.recv().await.expect("événement");
        assert_eq!(event.kind, "accounts-updated");
        assert_eq!(event.account_id, "perso");
        assert_eq!(event.folder_path, "");
        assert!(event.report.is_none());
    }

    #[tokio::test]
    async fn update_password_rejects_empty_and_oauth_and_updates_vault() {
        use super::{update_password, UpdatePasswordRequest};
        use crate::discovery::DiscoveryEndpoints;
        use crate::dto::ApiJson;
        use crate::secrets::SecretBackend;
        use crate::state::AppState;
        use axum::extract::{Path, State};
        use lavande_mail::config::{AccountConfig, AuthConfig, Encryption, Endpoint};
        use lavande_mail::tls::TlsOptions;
        use std::sync::Arc;

        let dir = tempfile::tempdir().expect("tempdir");
        let state = Arc::new(
            AppState::open_with(
                dir.path(),
                TlsOptions::default(),
                DiscoveryEndpoints::default(),
                SecretBackend::File,
            )
            .await
            .expect("état"),
        );
        let endpoint = Endpoint {
            host: "imap.lavande.fr".to_string(),
            port: 993,
            encryption: Encryption::Tls,
        };
        let pwd_account = AccountConfig {
            id: "pro".to_string(),
            label: "Travail".to_string(),
            email: "roman@grenoble.archi.fr".to_string(),
            username: "roman".to_string(),
            imap: endpoint.clone(),
            smtp: Endpoint {
                port: 465,
                ..endpoint.clone()
            },
            auth: AuthConfig::Password {
                password: "ancien-mdp".to_string(),
            },
            synced_folders: Some(vec!["INBOX".to_string()]),
            ai_folders: None,
        };
        let oauth_account = AccountConfig {
            id: "gmail".to_string(),
            label: "Gmail".to_string(),
            email: "roman@gmail.com".to_string(),
            username: "roman@gmail.com".to_string(),
            imap: endpoint.clone(),
            smtp: Endpoint {
                port: 465,
                ..endpoint
            },
            auth: AuthConfig::OAuth2 {
                client_id: "cid".to_string(),
                client_secret: String::new(),
                refresh_token: "rt".to_string(),
                token_endpoint: "https://oauth2.googleapis.com/token".to_string(),
            },
            synced_folders: None,
            ai_folders: None,
        };
        state.add_account(&pwd_account, &[]).await.expect("pwd");
        state.add_account(&oauth_account, &[]).await.expect("oauth");

        // Mot de passe vide refusé en 400
        let empty = update_password(
            Path("pro".to_string()),
            State(Arc::clone(&state)),
            ApiJson(UpdatePasswordRequest {
                password: String::new(),
                username: None,
            }),
        )
        .await
        .err()
        .expect("refus attendu");
        assert_eq!(empty.status(), StatusCode::BAD_REQUEST);

        // Compte OAuth2 refusé en 400
        let oauth_err = update_password(
            Path("gmail".to_string()),
            State(Arc::clone(&state)),
            ApiJson(UpdatePasswordRequest {
                password: "nouveau".to_string(),
                username: None,
            }),
        )
        .await
        .err()
        .expect("refus attendu");
        assert_eq!(oauth_err.status(), StatusCode::BAD_REQUEST);

        // Compte inconnu refusé en 404
        let missing = update_password(
            Path("inconnu".to_string()),
            State(Arc::clone(&state)),
            ApiJson(UpdatePasswordRequest {
                password: "nouveau".to_string(),
                username: None,
            }),
        )
        .await
        .err()
        .expect("404 attendu");
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        // Mise à jour directe dans le coffre : remplace le secret, lève
        // `needs_reauth` et conserve les réglages de dossiers.
        state.mark_reauth_required("pro").await.expect("mark");
        assert!(state.stored_account("pro").expect("stored").needs_reauth);

        let updated = state
            .update_account_password("pro", "nouveau-mdp-42", Some("roman.pro"))
            .await
            .expect("maj");
        assert!(!updated.needs_reauth);
        assert_eq!(updated.username, "roman.pro");
        assert_eq!(updated.synced_folders, Some(vec!["INBOX".to_string()]));

        let reloaded = state.account("pro").await.expect("relecture");
        assert_eq!(reloaded.username, "roman.pro");
        assert!(matches!(
            reloaded.auth,
            AuthConfig::Password { ref password } if password == "nouveau-mdp-42"
        ));
    }
}
