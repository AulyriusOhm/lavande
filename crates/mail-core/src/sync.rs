//! Account-level sync: one connection, folder discovery, then mapped folders.

use chrono::{Duration, SecondsFormat, Utc};

use crate::config::{AccountConfig, FolderMapping};
use crate::error::MailError;
use crate::gmail;
use crate::imap::{self, SyncReport};
use crate::model::Folder;
use crate::store::Store;
use crate::tls::TlsOptions;

const EVICT_BODY_DAYS: u32 = 30;

pub async fn sync_account(
    store: &Store,
    cfg: &AccountConfig,
    mapping: &FolderMapping,
) -> Result<Vec<(String, SyncReport)>, MailError> {
    sync_account_with(store, cfg, mapping, &TlsOptions::default()).await
}

pub async fn sync_account_with(
    store: &Store,
    cfg: &AccountConfig,
    mapping: &FolderMapping,
    tls_options: &TlsOptions,
) -> Result<Vec<(String, SyncReport)>, MailError> {
    sync_account_selected(store, cfg, mapping, tls_options, None).await
}

/// Syncs `synced_folders` (`None` = all discovered folders) on a single IMAP session.
pub async fn sync_account_selected(
    store: &Store,
    cfg: &AccountConfig,
    mapping: &FolderMapping,
    tls_options: &TlsOptions,
    synced_folders: Option<&[String]>,
) -> Result<Vec<(String, SyncReport)>, MailError> {
    cfg.validate()?;
    store.upsert_account(&cfg.id, &cfg.label, &cfg.email)?;

    let mut session = imap::connect_with(cfg, tls_options).await?;
    // RFC 5161: ENABLE must run before SELECT.
    imap::enable_condstore(&mut session).await;
    let folders = imap::list_folders(&mut session, &cfg.id).await?;
    for folder in &folders {
        // Preserve stored sync state: the folder row is refreshed by the sync
        // itself, and a blank last_sync_at would force a full reconcile every time.
        let mut record = folder.clone();
        if let Some(stored) = store.get_folder(&cfg.id, &folder.path)? {
            record.uidvalidity = stored.uidvalidity;
            record.uidnext = stored.uidnext;
            record.modseq = stored.modseq;
            record.last_sync_at = stored.last_sync_at;
            record.color = stored.color;
            record.text_color = stored.text_color;
        }
        store.upsert_folder(&record)?;
    }

    if gmail::is_gmail_account(cfg) {
        match gmail::sync_label_colors(store, cfg).await {
            Ok(updated) => {
                tracing::debug!(account = %cfg.id, updated, "couleurs de libellés Gmail synchronisées");
            }
            Err(error) => {
                tracing::debug!(account = %cfg.id, %error, "couleurs de libellés Gmail indisponibles");
            }
        }
    }

    let mut reports = Vec::new();
    let mut pending_previews: Vec<(String, Vec<u32>)> = Vec::new();
    for folder in &folders {
        if !auto_syncs(folder, synced_folders) {
            continue;
        }
        match imap::sync_folder(&mut session, store, &cfg.id, &folder.path, mapping).await {
            Ok(report) => {
                if !report.preview_uids.is_empty() {
                    pending_previews.push((folder.path.clone(), report.preview_uids.clone()));
                }
                reports.push((folder.path.clone(), report));
            }
            Err(error) => {
                tracing::warn!(account = %cfg.id, folder = %folder.path, %error, "dossier non synchronisé");
                // Reconnect after a folder error: a bad response can desync the IMAP stream.
                session = imap::connect_with(cfg, tls_options).await?;
                imap::enable_condstore(&mut session).await;
            }
        }
    }

    // Fetch previews on the existing session after folder reconciliation.
    let mut session_healthy = true;
    for (folder_path, uids) in pending_previews {
        if let Err(error) = session.select(&folder_path).await {
            tracing::warn!(account = %cfg.id, folder = %folder_path, %error, "aperçus : dossier inaccessible");
            session_healthy = false;
            break;
        }
        if !imap::fetch_previews_selected(&mut session, store, &cfg.id, &folder_path, &uids).await {
            session_healthy = false;
            break;
        }
    }

    evict_bodies(store, &cfg.id);

    if session_healthy {
        if let Err(error) = session.logout().await {
            tracing::warn!(%error, "fermeture de la session imap");
        }
    }
    Ok(reports)
}

/// Drops the bodies loaded more than `EVICT_BODY_DAYS` ago. A failure leaves the
/// store as it was and never fails the sync that just succeeded.
fn evict_bodies(store: &Store, account_id: &str) {
    let cutoff = (Utc::now() - Duration::days(i64::from(EVICT_BODY_DAYS)))
        .to_rfc3339_opts(SecondsFormat::Secs, true);
    match store.evict_bodies_before(account_id, &cutoff) {
        Ok(evicted) => tracing::debug!(account = account_id, evicted, "corps évincés"),
        Err(error) => tracing::warn!(account = account_id, %error, "éviction des corps impossible"),
    }
}

/// `true` when the automatic pass of the account covers `folder`: the explicit
/// selection when there is one, every discovered folder otherwise.
pub fn auto_syncs(folder: &Folder, synced_folders: Option<&[String]>) -> bool {
    match synced_folders {
        Some(paths) => paths.iter().any(|path| path == &folder.path),
        None => true,
    }
}

#[cfg(test)]
mod tests {
    use super::auto_syncs;
    use crate::model::{Folder, FolderRole};

    fn folder(path: &str, role: FolderRole) -> Folder {
        Folder {
            account_id: "perso".to_string(),
            path: path.to_string(),
            name: path.to_string(),
            role,
            uidvalidity: 1,
            uidnext: 1,
            last_sync_at: None,
            modseq: None,
            delimiter: None,
            color: None,
            text_color: None,
        }
    }

    #[test]
    fn no_selection_syncs_every_discovered_folder() {
        assert!(auto_syncs(&folder("INBOX", FolderRole::Inbox), None));
        assert!(auto_syncs(&folder("Archive", FolderRole::Archive), None));
        assert!(auto_syncs(&folder("Projets", FolderRole::Other), None));
    }

    #[test]
    fn an_explicit_selection_limits_the_pass_to_it() {
        let selection = vec!["Archive".to_string()];
        assert!(auto_syncs(
            &folder("Archive", FolderRole::Archive),
            Some(&selection)
        ));
        assert!(!auto_syncs(
            &folder("INBOX", FolderRole::Inbox),
            Some(&selection)
        ));
    }

    #[test]
    fn a_custom_folder_can_be_selected_by_name() {
        let selection = vec!["Projets".to_string()];
        assert!(auto_syncs(
            &folder("Projets", FolderRole::Other),
            Some(&selection)
        ));
    }

    #[test]
    fn an_empty_selection_syncs_nothing() {
        let selection: Vec<String> = Vec::new();
        assert!(!auto_syncs(
            &folder("INBOX", FolderRole::Inbox),
            Some(&selection)
        ));
        assert!(!auto_syncs(
            &folder("Projets", FolderRole::Other),
            Some(&selection)
        ));
    }

    #[test]
    fn a_selection_naming_a_missing_folder_matches_nothing() {
        let selection = vec!["Absent".to_string()];
        assert!(!auto_syncs(
            &folder("INBOX", FolderRole::Inbox),
            Some(&selection)
        ));
    }
}
