//! SQLite-backed local store for accounts, folders, messages and threads.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use chrono::{DateTime, SecondsFormat, Utc};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, Row, ToSql};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::error::MailError;
use crate::mime::ParsedMessage;
use crate::model::{
    Address, AttachmentMeta, Flags, Folder, FolderLabel, FolderRole, Message, MessageDto, PgpState,
    Thread,
};

const SCHEMA: &str = include_str!("schema.sql");
const SCHEMA_VERSION: i64 = 16;

const REINDEX_BATCH: i64 = 5000;

/// Rows written per statement: stays under SQLite's bound-variable ceiling.
const SQL_CHUNK: usize = 500;

/// The rows `evict_bodies_before` empties: selected for reindexing and updated
/// with the same predicate, so the index says exactly what the table says.
const EVICTABLE: &str = "account_id = ?1 AND date < ?2 AND starred = 0 \
     AND (body_text IS NOT NULL OR body_html IS NOT NULL) \
     AND folder_path NOT IN \
     (SELECT path FROM folders WHERE account_id = ?1 AND role = ?3)";
const MESSAGE_COLUMNS: &str = "account_id, folder_path, uid, uidvalidity, thread_id, message_id, \
     in_reply_to, references_json, from_json, to_json, cc_json, subject, date, unread, starred, \
     answered, size, pgp, preview, body_text, body_html, pgp_detail, spam_score, spam_action, \
     spam_symbols, forwarded_alias";
/// Like `MESSAGE_COLUMNS` without `body_text`/`body_html` (avoids SQLite overflow pages in lists/search).
const MESSAGE_SUMMARY_COLUMNS: &str =
    "account_id, folder_path, uid, uidvalidity, thread_id, message_id, \
     in_reply_to, references_json, from_json, to_json, cc_json, subject, date, unread, starred, \
     answered, size, pgp, preview, NULL AS body_text, NULL AS body_html, pgp_detail, spam_score, \
     spam_action, spam_symbols, forwarded_alias";

/// Tombstone TTL for dropped UIDs: covers Exchange async `MOVE` convergence delay.
const TOMBSTONE_TTL: Duration = Duration::from_secs(600);

type Tombstones = HashMap<(String, String, u32, u32), Instant>;

mod mutation;
pub use mutation::Mutation;

#[derive(Clone)]
pub struct Store {
    conn: Arc<Mutex<Connection>>,
    read_conn: Arc<Mutex<Connection>>,
    tombstones: Arc<Mutex<Tombstones>>,
    pub(crate) gmail_refreshes: Arc<crate::gmail::Refreshes>,
}

/// Per-folder message totals, as stored locally.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct FolderCount {
    pub path: String,
    pub total: usize,
    pub unread: usize,
}

/// One address the mailbox has traded mail with, every account merged: what
/// the recipient field and the contacts search propose.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Contact {
    pub email: String,
    pub name: Option<String>,
    pub received: i64,
    pub sent: i64,
    pub last_seen: Option<String>,
}

/// Résultat persisté du modèle de décision (Système 1) pour un message.
/// Stocké localement dans SQLite (calcul local ou hérité via synchro E2EE).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct MailDecision {
    pub account_id: String,
    pub folder_path: String,
    pub uid: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    pub content_hash: String,
    pub schema_version: i64,
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub category: String,
    pub category_conf: f64,
    pub category_probs: HashMap<String, f64>,
    pub urgency: f64,
    pub needs_reply: f64,
    pub has_task: f64,
    pub has_event: f64,
    pub security: String,
    pub security_conf: f64,
    pub cleanup_score: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assignee: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assignee_conf: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totp_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub totp_service: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested_folder: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggested_folder_conf: Option<f64>,
    pub decided_at: i64,
    #[serde(default = "default_decision_source")]
    pub source: String,
}

fn default_decision_source() -> String {
    "local".to_string()
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, MailError> {
        let path = path.as_ref();
        let write_conn = Connection::open(path)?;
        let store = Self::from_connection(write_conn)?;
        if path != Path::new(":memory:") {
            if let Ok(reader) = Connection::open_with_flags(
                path,
                OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
            ) {
                let _ = reader.execute_batch(
                    "PRAGMA query_only = ON;
                     PRAGMA temp_store = MEMORY;
                     PRAGMA cache_size = -32000;
                     PRAGMA mmap_size = 268435456;",
                );
                let _ = reader.busy_timeout(Duration::from_secs(5));
                return Ok(Self {
                    read_conn: Arc::new(Mutex::new(reader)),
                    ..store
                });
            }
        }
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, MailError> {
        Self::from_connection(Connection::open_in_memory()?)
    }

    fn from_connection(conn: Connection) -> Result<Self, MailError> {
        conn.pragma_update(None, "foreign_keys", true)?;
        let _ = conn.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0));
        let _ = conn.execute_batch(
            "PRAGMA synchronous = NORMAL;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -64000;
             PRAGMA mmap_size = 268435456;",
        );
        conn.busy_timeout(Duration::from_secs(5))?;
        let conn = Arc::new(Mutex::new(conn));
        let read_conn = Arc::clone(&conn);
        Ok(Self {
            conn,
            read_conn,
            tombstones: Arc::new(Mutex::new(HashMap::new())),
            gmail_refreshes: Arc::default(),
        })
    }

    fn conn(&self) -> Result<MutexGuard<'_, Connection>, MailError> {
        self.conn
            .lock()
            .map_err(|_| MailError::Lock("verrou de la base locale empoisonné".to_string()))
    }

    fn read_conn(&self) -> Result<MutexGuard<'_, Connection>, MailError> {
        self.read_conn
            .lock()
            .map_err(|_| MailError::Lock("verrou lecture de la base locale empoisonné".to_string()))
    }

    /// Applies pending migrations. Idempotent.
    pub fn migrate(&self) -> Result<(), MailError> {
        let conn = self.conn()?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
        tracing::debug!(version, target = SCHEMA_VERSION, "mail store migration");
        if version < SCHEMA_VERSION {
            conn.execute_batch(SCHEMA)?;
            add_missing_columns(&conn)?;
            if version < 7 {
                backfill_attachment_flags(&conn)?;
                backfill_search_index(&conn)?;
            }
            if version < 8 {
                backfill_contacts(&conn)?;
            }
            if version < 14 {
                backfill_message_references(&conn)?;
            }
            conn.pragma_update(None, "user_version", SCHEMA_VERSION)?;
        }
        let healed = heal_reply_threads_on(&conn)?;
        if healed > 0 {
            tracing::info!(healed, "fils de réponse réalignés sur leur parent");
        }
        Ok(())
    }

    pub fn upsert_account(&self, id: &str, label: &str, email: &str) -> Result<(), MailError> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO accounts (id, label, email) VALUES (?1, ?2, ?3) \
             ON CONFLICT(id) DO UPDATE SET label = excluded.label, email = excluded.email",
            params![id, label, email],
        )?;
        Ok(())
    }

    /// Returns whether PGP decryption is enabled for `account_id` (defaults to `true`).
    pub fn pgp_enabled(&self, account_id: &str) -> Result<bool, MailError> {
        let conn = self.read_conn()?;
        let stored: Option<i64> = conn
            .query_row(
                "SELECT pgp FROM accounts WHERE id = ?1",
                params![account_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(stored.unwrap_or(1) != 0)
    }

    /// Sets the PGP switch of one account; nothing else changes.
    pub fn set_pgp_enabled(&self, account_id: &str, enabled: bool) -> Result<(), MailError> {
        let conn = self.conn()?;
        require_one(
            conn.execute(
                "UPDATE accounts SET pgp = ?2 WHERE id = ?1",
                params![account_id, enabled],
            )?,
            "account",
        )
    }

    /// Clears decrypted bodies, previews, and PGP details for `account_id`; returns affected count.
    pub fn close_encrypted_bodies(&self, account_id: &str) -> Result<usize, MailError> {
        let conn = self.conn()?;
        Ok(conn.execute(
            "UPDATE messages SET body_text = NULL, body_html = NULL, preview = '', \
             pgp_detail = NULL WHERE account_id = ?1 AND pgp = ?2",
            params![account_id, PgpState::Encrypted.as_str()],
        )?)
    }

    pub fn upsert_folder(&self, folder: &Folder) -> Result<(), MailError> {
        let conn = self.conn()?;
        conn.execute(
            "INSERT INTO folders (account_id, path, name, role, uidvalidity, uidnext, last_sync_at, modseq, delimiter, color, text_color) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11) \
             ON CONFLICT(account_id, path) DO UPDATE SET name = excluded.name, \
             role = excluded.role, uidvalidity = excluded.uidvalidity, \
             uidnext = excluded.uidnext, last_sync_at = excluded.last_sync_at, \
             modseq = excluded.modseq, delimiter = excluded.delimiter, \
             color = COALESCE(excluded.color, folders.color), \
             text_color = COALESCE(excluded.text_color, folders.text_color)",
            params![
                folder.account_id,
                folder.path,
                folder.name,
                folder.role.as_str(),
                folder.uidvalidity,
                folder.uidnext,
                folder.last_sync_at.map(format_date),
                folder.modseq,
                folder.delimiter,
                folder.color,
                folder.text_color,
            ],
        )?;
        Ok(())
    }

    /// Met à jour les couleurs de dossiers/libellés d'un compte (efface celles
    /// absentes de `colors`). Retourne le nombre de dossiers colorés mis à jour.
    pub fn set_folder_colors(
        &self,
        account_id: &str,
        colors: &HashMap<String, (String, Option<String>)>,
    ) -> Result<usize, MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE folders SET color = NULL, text_color = NULL WHERE account_id = ?1",
            params![account_id],
        )?;
        let mut updated = 0;
        {
            let mut stmt = tx.prepare(
                "UPDATE folders SET color = ?3, text_color = ?4 \
                 WHERE account_id = ?1 AND path = ?2",
            )?;
            for (path, (bg, fg)) in colors {
                updated += stmt.execute(params![account_id, path, bg, fg])?;
            }
        }
        tx.commit()?;
        Ok(updated)
    }

    pub(crate) fn apply_folder_color_changes(&self, changes: &[Folder]) -> Result<bool, MailError> {
        if changes.is_empty() {
            return Ok(false);
        }
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        let mut changed = false;
        {
            let mut stmt = tx.prepare(
                "UPDATE folders SET color = ?3, text_color = ?4 \
                 WHERE account_id = ?1 AND path = ?2 AND (color IS NOT ?3 OR text_color IS NOT ?4)",
            )?;
            for folder in changes {
                changed |= stmt.execute(params![
                    folder.account_id,
                    folder.path,
                    folder.color,
                    folder.text_color,
                ])? > 0;
            }
        }
        tx.commit()?;
        Ok(changed)
    }

    pub fn get_folder(&self, account_id: &str, path: &str) -> Result<Option<Folder>, MailError> {
        let conn = self.read_conn()?;
        get_folder_on(&conn, account_id, path)
    }

    /// Every folder known for one account, by path.
    pub fn list_folders(&self, account_id: &str) -> Result<Vec<Folder>, MailError> {
        let conn = self.read_conn()?;
        let mut statement = conn.prepare(
            "SELECT account_id, path, name, role, uidvalidity, uidnext, last_sync_at, modseq, \
             delimiter, color, text_color FROM folders WHERE account_id = ?1 ORDER BY path",
        )?;
        let rows = statement.query_map(params![account_id], FolderRow::read)?;
        let mut folders = Vec::new();
        for row in rows {
            folders.push(row?.into_folder()?);
        }
        Ok(folders)
    }

    /// Message totals per folder, computed from the local store (no IMAP round-trip).
    pub fn folder_counts(&self, account_id: &str) -> Result<Vec<FolderCount>, MailError> {
        let conn = self.read_conn()?;
        let mut statement = conn.prepare(
            "SELECT folder_path, COUNT(*), COALESCE(SUM(unread), 0) \
             FROM messages WHERE account_id = ?1 GROUP BY folder_path ORDER BY folder_path",
        )?;
        let rows = statement.query_map(params![account_id], |row| {
            Ok(FolderCount {
                path: row.get(0)?,
                total: row.get::<_, i64>(1)? as usize,
                unread: row.get::<_, i64>(2)? as usize,
            })
        })?;
        let mut counts = Vec::new();
        for row in rows {
            counts.push(row?);
        }
        Ok(counts)
    }

    /// Every account as `(id, label, email)`, in insertion order.
    pub fn list_accounts(&self) -> Result<Vec<(String, String, String)>, MailError> {
        let conn = self.read_conn()?;
        let mut statement = conn.prepare("SELECT id, label, email FROM accounts ORDER BY rowid")?;
        let rows = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?;
        let mut accounts = Vec::new();
        for row in rows {
            accounts.push(row?);
        }
        Ok(accounts)
    }

    /// Drops an account and every row stored under it in one transaction;
    /// returns how many rows were deleted, `0` when the account is unknown.
    pub fn delete_account(&self, account_id: &str) -> Result<usize, MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        drop_search_index(&tx, "account_id = ?1", params![account_id])?;
        let mut deleted = tx.execute(
            "DELETE FROM messages WHERE account_id = ?1",
            params![account_id],
        )?;
        deleted += tx.execute(
            "DELETE FROM attachments WHERE account_id = ?1",
            params![account_id],
        )?;
        tx.execute(
            "DELETE FROM message_references WHERE account_id = ?1",
            params![account_id],
        )?;
        tx.execute(
            "DELETE FROM mail_decisions WHERE account_id = ?1",
            params![account_id],
        )?;
        tx.execute(
            "DELETE FROM contacts WHERE account_id = ?1",
            params![account_id],
        )?;
        deleted += tx.execute(
            "DELETE FROM folders WHERE account_id = ?1",
            params![account_id],
        )?;
        deleted += tx.execute("DELETE FROM accounts WHERE id = ?1", params![account_id])?;
        tx.commit()?;
        Ok(deleted)
    }

    /// Upserts a message by `(account_id, folder_path, uid)`, preserving existing body/preview/PGP/attachments.
    pub fn upsert_message(&self, message: &Message) -> Result<(), MailError> {
        self.upsert_message_with_attachment(message, !message.attachments.is_empty())
    }

    /// Like `upsert_message`, with a header-level `has_attachments` hint (only raised here; `set_body` sets ground truth).
    pub fn upsert_message_with_attachment(
        &self,
        message: &Message,
        has_attachment: bool,
    ) -> Result<(), MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "INSERT INTO messages (account_id, folder_path, uid, uidvalidity, \
             thread_id, message_id, in_reply_to, references_json, from_json, to_json, cc_json, \
             subject, date, unread, starred, answered, size, pgp, preview, body_text, body_html, \
             pgp_detail, has_attachment) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, \
             ?17, ?18, ?19, ?20, ?21, ?22, ?23) \
             ON CONFLICT(account_id, folder_path, uid) DO UPDATE SET \
             forwarded_alias = NULL, \
             uidvalidity = excluded.uidvalidity, thread_id = excluded.thread_id, \
             message_id = excluded.message_id, in_reply_to = excluded.in_reply_to, \
             references_json = excluded.references_json, from_json = excluded.from_json, \
             to_json = excluded.to_json, cc_json = excluded.cc_json, \
             subject = excluded.subject, date = excluded.date, unread = excluded.unread, \
             starred = excluded.starred, answered = excluded.answered, \
             size = excluded.size, pgp = excluded.pgp, \
             has_attachment = MAX(messages.has_attachment, excluded.has_attachment)",
            params![
                message.account_id,
                message.folder_path,
                message.uid,
                message.uidvalidity,
                message.thread_id,
                message.message_id,
                message.in_reply_to,
                to_json(&message.references)?,
                to_json(&message.from)?,
                to_json(&message.to)?,
                to_json(&message.cc)?,
                message.subject,
                message.date.map(format_date),
                message.flags.unread,
                message.flags.starred,
                message.flags.answered,
                message.size,
                message.pgp.as_str(),
                message.preview,
                message.body_text,
                message.body_html,
                to_json_option(&message.pgp_detail)?,
                has_attachment,
            ],
        )?;
        if !message.attachments.is_empty() {
            tx.execute(
                "DELETE FROM attachments WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
                params![message.account_id, message.folder_path, message.uid],
            )?;
            insert_attachments(
                &tx,
                &message.account_id,
                &message.folder_path,
                message.uid,
                &message.attachments,
            )?;
        }
        sync_message_references(
            &tx,
            &message.account_id,
            &message.folder_path,
            message.uid,
            &message.references,
        )?;
        index_message(
            &tx,
            rowid_of(&tx, &message.account_id, &message.folder_path, message.uid)?,
        )?;
        collect_contacts(
            &tx,
            &message.account_id,
            &message.folder_path,
            &message.from,
            &message.to,
            &message.cc,
            message.date.map(format_date).as_deref(),
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Batch header upsert + thread alignment + FTS/contacts in a single SQLite transaction.
    pub fn upsert_headers_batch(&self, items: &[(MessageDto, bool)]) -> Result<usize, MailError> {
        if items.is_empty() {
            return Ok(0);
        }
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO messages (account_id, folder_path, uid, uidvalidity, \
                 thread_id, message_id, in_reply_to, references_json, from_json, to_json, cc_json, \
                 subject, date, unread, starred, answered, size, pgp, preview, body_text, body_html, \
                 pgp_detail, has_attachment, forwarded_alias) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, \
                 ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24) \
                 ON CONFLICT(account_id, folder_path, uid) DO UPDATE SET \
                 forwarded_alias = excluded.forwarded_alias, \
                 uidvalidity = excluded.uidvalidity, thread_id = excluded.thread_id, \
                 message_id = excluded.message_id, in_reply_to = excluded.in_reply_to, \
                 references_json = excluded.references_json, from_json = excluded.from_json, \
                 to_json = excluded.to_json, cc_json = excluded.cc_json, \
                 subject = excluded.subject, date = excluded.date, unread = excluded.unread, \
                 starred = excluded.starred, answered = excluded.answered, \
                 size = excluded.size, pgp = excluded.pgp, \
                 has_attachment = MAX(messages.has_attachment, excluded.has_attachment)",
            )?;
            for (message, has_attachment) in items {
                stmt.execute(params![
                    message.account_id,
                    message.folder_path,
                    message.uid,
                    message.uidvalidity,
                    message.thread_id,
                    message.message_id,
                    message.in_reply_to,
                    to_json(&message.references)?,
                    to_json(&message.from)?,
                    to_json(&message.to)?,
                    to_json(&message.cc)?,
                    message.subject,
                    message.date.map(format_date),
                    message.flags.unread,
                    message.flags.starred,
                    message.flags.answered,
                    message.size,
                    message.pgp.as_str(),
                    message.preview,
                    message.body_text,
                    message.body_html,
                    to_json_option(&message.pgp_detail)?,
                    has_attachment,
                    to_json_option(&message.umbra)?,
                ])?;
                if !message.attachments.is_empty() {
                    tx.execute(
                        "DELETE FROM attachments WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
                        params![message.account_id, message.folder_path, message.uid],
                    )?;
                    insert_attachments(
                        &tx,
                        &message.account_id,
                        &message.folder_path,
                        message.uid,
                        &message.attachments,
                    )?;
                }
                sync_message_references(
                    &tx,
                    &message.account_id,
                    &message.folder_path,
                    message.uid,
                    &message.references,
                )?;
                index_message(
                    &tx,
                    rowid_of(&tx, &message.account_id, &message.folder_path, message.uid)?,
                )?;
                collect_contacts(
                    &tx,
                    &message.account_id,
                    &message.folder_path,
                    &message.from,
                    &message.to,
                    &message.cc,
                    message.date.map(format_date).as_deref(),
                )?;
                let thread_id = match message.in_reply_to.as_deref() {
                    Some(in_reply_to) => {
                        match thread_of_message_on(&tx, &message.account_id, in_reply_to)? {
                            Some(parent_thread) if parent_thread != message.thread_id => {
                                rethread_on(
                                    &tx,
                                    &message.account_id,
                                    &message.folder_path,
                                    message.uid,
                                    &parent_thread,
                                )?;
                                parent_thread
                            }
                            _ => message.thread_id.clone(),
                        }
                    }
                    None => message.thread_id.clone(),
                };
                if let Some(message_id) = &message.message_id {
                    relink_replies_on(&tx, &message.account_id, message_id, &thread_id)?;
                }
            }
        }
        tx.commit()?;
        Ok(items.len())
    }

    /// Writes the aperçu of one message, leaving its body alone: it comes from
    /// the first bytes the sync pulled, not from a stored body.
    pub fn set_preview(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
        preview: &str,
    ) -> Result<(), MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE messages SET preview = ?4 \
             WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
            params![account_id, folder_path, uid, preview],
        )?;
        index_message(&tx, rowid_of(&tx, account_id, folder_path, uid)?)?;
        tx.commit()?;
        Ok(())
    }

    /// Writes a batch of previews inside a single SQLite transaction.
    pub fn set_previews_batch(
        &self,
        account_id: &str,
        folder_path: &str,
        entries: &[(u32, String)],
    ) -> Result<(), MailError> {
        if entries.is_empty() {
            return Ok(());
        }
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare_cached(
                "UPDATE messages SET preview = ?4 \
                 WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
            )?;
            for (uid, preview) in entries {
                // Un uid disparu entre-temps (déplacé ou supprimé) n'a rien à réindexer.
                if stmt.execute(params![account_id, folder_path, uid, preview])? > 0 {
                    index_message(&tx, rowid_of(&tx, account_id, folder_path, *uid)?)?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Evicts cached bodies loaded before `cutoff` (RFC 3339), keeping previews, drafts, and starred messages.
    pub fn evict_bodies_before(&self, account_id: &str, cutoff: &str) -> Result<usize, MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        let emptied: Vec<i64> = {
            let mut statement =
                tx.prepare(&format!("SELECT rowid FROM messages WHERE {EVICTABLE}"))?;
            let rows = statement
                .query_map(
                    params![account_id, cutoff, FolderRole::Drafts.as_str()],
                    |row| row.get(0),
                )?
                .collect::<Result<_, _>>()?;
            rows
        };
        let count = tx.execute(
            &format!(
                "UPDATE messages SET body_text = NULL, body_html = NULL, pgp_detail = NULL \
                 WHERE {EVICTABLE}"
            ),
            params![account_id, cutoff, FolderRole::Drafts.as_str()],
        )?;
        for rowid in emptied {
            index_message(&tx, rowid)?;
        }
        tx.commit()?;
        Ok(count)
    }

    pub fn get_message(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
    ) -> Result<Option<Message>, MailError> {
        Ok(self
            .get_message_dto(account_id, folder_path, uid)?
            .map(|dto| dto.message))
    }

    pub fn get_message_dto(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
    ) -> Result<Option<MessageDto>, MailError> {
        let conn = self.read_conn()?;
        let sql = format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages \
             WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3"
        );
        let row = conn
            .query_row(
                &sql,
                params![account_id, folder_path, uid],
                MessageRow::read,
            )
            .optional()?;
        let Some(row) = row else { return Ok(None) };
        let mut dto = row.into_dto()?;
        let mut attachments = attachments_of_on(&conn, account_id, folder_path, Some(&[uid]))?;
        dto.message.attachments = attachments.remove(&uid).unwrap_or_default();
        Ok(Some(dto))
    }

    /// Flags of every message of a folder, in one query.
    pub fn flags_in_folder(
        &self,
        account_id: &str,
        folder_path: &str,
    ) -> Result<HashMap<u32, Flags>, MailError> {
        let conn = self.read_conn()?;
        let mut statement = conn.prepare(
            "SELECT uid, unread, starred, answered FROM messages \
             WHERE account_id = ?1 AND folder_path = ?2",
        )?;
        let rows = statement.query_map(params![account_id, folder_path], |row| {
            Ok((
                row.get::<_, u32>(0)?,
                Flags {
                    unread: row.get(1)?,
                    starred: row.get(2)?,
                    answered: row.get(3)?,
                },
            ))
        })?;
        let mut by_uid = HashMap::new();
        for row in rows {
            let (uid, flags) = row?;
            by_uid.insert(uid, flags);
        }
        Ok(by_uid)
    }

    /// Updates `unread`/`starred` only (`answered` is owned by server sync).
    pub fn set_flags(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
        flags: &Flags,
    ) -> Result<(), MailError> {
        let conn = self.conn()?;
        let updated = conn.execute(
            "UPDATE messages SET unread = ?4, starred = ?5 \
             WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
            params![account_id, folder_path, uid, flags.unread, flags.starred],
        )?;
        require_one(updated, "message")
    }

    /// Persists Rspamd score/action/symbols atomically (untouched by subsequent sync upserts).
    pub fn set_spam_score(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
        score: f64,
        action: &str,
    ) -> Result<(), MailError> {
        self.set_spam_verdict(account_id, folder_path, uid, score, action, &[])
    }

    /// Verdict Rspamd complet d'un message : score, action et symboles de
    /// sécurité/phishing retenus.
    pub fn set_spam_verdict(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
        score: f64,
        action: &str,
        symbols: &[String],
    ) -> Result<(), MailError> {
        let symbols_json = if symbols.is_empty() {
            None
        } else {
            Some(serde_json::to_string(symbols)?)
        };
        let conn = self.conn()?;
        require_one(
            conn.execute(
                "UPDATE messages SET spam_score = ?4, spam_action = ?5, spam_symbols = ?6 \
                 WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
                params![account_id, folder_path, uid, score, action, symbols_json],
            )?,
            "message",
        )
    }

    /// Compteurs Rspamd en base : `(total_scores, spams_au_dessus_du_seuil, alertes_phishing)`.
    /// Inclut aussi les décisions `source = 'rspamd'` afin que les spams
    /// déplacés vers le dossier Spam restent comptabilisés.
    pub fn spam_stats(&self, threshold: f64) -> Result<(u64, u64, u64), MailError> {
        let conn = self.read_conn()?;
        let (msg_scored, msg_spam, msg_phishing): (i64, i64, i64) = conn.query_row(
            "SELECT \
                COUNT(spam_score), \
                COALESCE(SUM(CASE WHEN spam_score >= ?1 THEN 1 ELSE 0 END), 0), \
                COALESCE(SUM(CASE WHEN spam_symbols IS NOT NULL AND spam_symbols != '' AND spam_symbols != '[]' THEN 1 ELSE 0 END), 0) \
             FROM messages",
            params![threshold],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        let (dec_total, dec_spam, dec_phishing): (i64, i64, i64) = conn
            .query_row(
                "SELECT \
                    COUNT(*), \
                    COALESCE(SUM(CASE WHEN category = 'spam' THEN 1 ELSE 0 END), 0), \
                    COALESCE(SUM(CASE WHEN security = 'phishing' THEN 1 ELSE 0 END), 0) \
                 FROM mail_decisions WHERE source = 'rspamd'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap_or((0, 0, 0));
        let scored = msg_scored.max(dec_total);
        let spam = msg_spam.max(dec_spam);
        let phishing = msg_phishing.max(dec_phishing);
        Ok((
            u64::try_from(scored).unwrap_or(0),
            u64::try_from(spam).unwrap_or(0),
            u64::try_from(phishing).unwrap_or(0),
        ))
    }

    /// Folder and uid of the message carrying this `Message-ID`, if stored.
    pub fn find_by_message_id(
        &self,
        account_id: &str,
        message_id: &str,
    ) -> Result<Option<(String, u32)>, MailError> {
        Ok(self
            .reply_target(account_id, message_id)?
            .map(|(path, uid, _)| (path, uid)))
    }

    pub fn reply_target(
        &self,
        account_id: &str,
        message_id: &str,
    ) -> Result<Option<(String, u32, u32)>, MailError> {
        let conn = self.read_conn()?;
        let found = conn
            .query_row(
                "SELECT folder_path, uid, uidvalidity FROM messages \
                 WHERE account_id = ?1 AND message_id = ?2 LIMIT 1",
                params![account_id, message_id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()?;
        Ok(found)
    }

    /// Thread the message carrying this `Message-ID` belongs to, if stored.
    pub fn thread_of_message(
        &self,
        account_id: &str,
        message_id: &str,
    ) -> Result<Option<String>, MailError> {
        let conn = self.read_conn()?;
        thread_of_message_on(&conn, account_id, message_id)
    }

    /// Moves one message to `thread_id`; `false` when it already was there.
    pub fn rethread(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
        thread_id: &str,
    ) -> Result<bool, MailError> {
        let conn = self.conn()?;
        rethread_on(&conn, account_id, folder_path, uid, thread_id)
    }

    /// Marks a message answered locally; returns whether a row matched.
    pub fn mark_answered(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
    ) -> Result<bool, MailError> {
        let conn = self.conn()?;
        let updated = conn.execute(
            "UPDATE messages SET answered = 1 \
             WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
            params![account_id, folder_path, uid],
        )?;
        Ok(updated > 0)
    }

    /// Writes many flag sets in one statement inside one transaction; returns
    /// how many rows matched.
    pub fn set_flags_batch(
        &self,
        account_id: &str,
        folder_path: &str,
        updates: &[(u32, Flags)],
    ) -> Result<usize, MailError> {
        if updates.is_empty() {
            return Ok(0);
        }
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        let mut updated = 0;
        for batch in updates.chunks(SQL_CHUNK) {
            let rows = vec!["(?, ?, ?, ?)"; batch.len()].join(", ");
            let sql = format!(
                "WITH updates (uid, unread, starred, answered) AS (VALUES {rows}) \
                 UPDATE messages SET unread = updates.unread, starred = updates.starred, \
                 answered = updates.answered FROM updates \
                 WHERE messages.account_id = ? AND messages.folder_path = ? \
                 AND messages.uid = updates.uid"
            );
            let mut values: Vec<&dyn ToSql> = Vec::with_capacity(batch.len() * 4 + 2);
            for (uid, flags) in batch {
                values.push(uid);
                values.push(&flags.unread);
                values.push(&flags.starred);
                values.push(&flags.answered);
            }
            values.push(&account_id);
            values.push(&folder_path);
            updated += tx.execute(&sql, values.as_slice())?;
        }
        tx.commit()?;
        Ok(updated)
    }

    /// A sync can reuse the UID while FETCH is in flight. Match the generation
    /// returned by SELECT before replacing any body, hint, attachment or FTS row.
    pub fn set_body(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
        uidvalidity: u32,
        parsed: &ParsedMessage,
    ) -> Result<(), MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        let updated = tx.execute(
            "UPDATE messages SET body_text = ?4, body_html = ?5, preview = ?6, pgp = ?7, \
             pgp_detail = ?8, has_attachment = ?9, forwarded_alias = ?10 \
             WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3 AND uidvalidity = ?11",
            params![
                account_id,
                folder_path,
                uid,
                parsed.body_text,
                parsed.body_html,
                parsed.preview,
                parsed.pgp.as_str(),
                to_json_option(&parsed.pgp_detail)?,
                !parsed.attachments.is_empty(),
                to_json_option(&parsed.umbra)?,
                uidvalidity,
            ],
        )?;
        if updated == 0 {
            return Err(MailError::UidValidity);
        }
        tx.execute(
            "DELETE FROM attachments WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
            params![account_id, folder_path, uid],
        )?;
        insert_attachments(&tx, account_id, folder_path, uid, &parsed.attachments)?;
        index_message(&tx, rowid_of(&tx, account_id, folder_path, uid)?)?;
        tx.commit()?;
        Ok(())
    }

    fn cached_uidvalidity(&self, account: &str, path: &str) -> Option<u32> {
        self.get_folder(account, path)
            .ok()
            .flatten()
            .map(|folder| folder.uidvalidity)
    }

    pub fn tombstone_uid(&self, account_id: &str, folder_path: &str, uid: u32) {
        if let Some(generation) = self.cached_uidvalidity(account_id, folder_path) {
            self.tombstone_uids(account_id, folder_path, generation, [uid]);
        }
    }

    pub(crate) fn tombstone_uids(
        &self,
        account: &str,
        path: &str,
        generation: u32,
        uids: impl IntoIterator<Item = u32>,
    ) {
        let now = Instant::now();
        if let Some(mut tombstones) = self.live_tombstones(now) {
            for uid in uids {
                tombstones.insert(uid_key(account, path, generation, uid), now);
            }
        }
    }

    /// Clears tombstones for `uids` so a subsequent sync can re-import them.
    pub fn forget_tombstones(&self, account_id: &str, folder_path: &str, uids: &[u32]) {
        let Some(generation) = self.cached_uidvalidity(account_id, folder_path) else {
            return;
        };
        let Some(mut tombstones) = self.live_tombstones(Instant::now()) else {
            return;
        };
        for uid in uids {
            tombstones.remove(&uid_key(account_id, folder_path, generation, *uid));
        }
    }

    /// Whether `uid` was dropped from `folder_path` less than `TOMBSTONE_TTL`
    /// ago.
    pub fn is_tombstoned(&self, account_id: &str, folder_path: &str, uid: u32) -> bool {
        self.cached_uidvalidity(account_id, folder_path)
            .is_some_and(|generation| {
                self.is_tombstoned_in(account_id, folder_path, generation, uid)
            })
    }

    pub(crate) fn is_tombstoned_in(
        &self,
        account: &str,
        path: &str,
        generation: u32,
        uid: u32,
    ) -> bool {
        self.live_tombstones(Instant::now())
            .is_some_and(|tombstones| {
                tombstones.contains_key(&uid_key(account, path, generation, uid))
            })
    }

    /// Drops the tombstones older than `TOMBSTONE_TTL` as of `now`.
    pub fn prune_tombstones(&self, now: Instant) {
        self.live_tombstones(now);
    }

    fn live_tombstones(&self, now: Instant) -> Option<MutexGuard<'_, Tombstones>> {
        let mut tombstones = self.tombstones.lock().ok()?;
        tombstones.retain(|_, at| now.saturating_duration_since(*at) < TOMBSTONE_TTL);
        Some(tombstones)
    }

    pub fn delete_message(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
    ) -> Result<(), MailError> {
        require_one(
            self.delete_messages(account_id, folder_path, &[uid])?,
            "message",
        )
    }

    /// Drops many messages and their attachments in one transaction; returns
    /// how many messages were stored.
    pub fn delete_messages(
        &self,
        account_id: &str,
        folder_path: &str,
        uids: &[u32],
    ) -> Result<usize, MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        let deleted = delete_messages_on(&tx, account_id, folder_path, uids)?;
        tx.commit()?;
        Ok(deleted)
    }

    /// Drops every message of a folder, keeping the folder row itself. Used
    /// when the server announces a new `UIDVALIDITY`.
    pub fn clear_folder(&self, account_id: &str, folder_path: &str) -> Result<usize, MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        let deleted = Self::clear_folder_on(&tx, account_id, folder_path)?;
        tx.commit()?;
        Ok(deleted)
    }

    fn clear_folder_on(
        tx: &rusqlite::Transaction<'_>,
        account_id: &str,
        folder_path: &str,
    ) -> Result<usize, MailError> {
        drop_search_index(
            tx,
            "account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        let deleted = tx.execute(
            "DELETE FROM messages WHERE account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        tx.execute(
            "DELETE FROM attachments WHERE account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        tx.execute(
            "DELETE FROM message_references WHERE account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        tx.execute(
            "DELETE FROM mail_decisions WHERE account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        Ok(deleted)
    }

    /// Clears a folder's cached messages and sync baseline so the next sync reloads it.
    pub fn reset_folder(&self, account_id: &str, folder_path: &str) -> Result<usize, MailError> {
        let deleted = self.clear_folder(account_id, folder_path)?;
        let conn = self.conn()?;
        conn.execute(
            "UPDATE folders SET modseq = NULL, last_sync_at = NULL \
             WHERE account_id = ?1 AND path = ?2",
            params![account_id, folder_path],
        )?;
        Ok(deleted)
    }

    /// Deletes a folder and all its messages in one transaction; returns removed message count.
    pub fn delete_folder(&self, account_id: &str, folder_path: &str) -> Result<usize, MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        drop_search_index(
            &tx,
            "account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        let deleted = tx.execute(
            "DELETE FROM messages WHERE account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        tx.execute(
            "DELETE FROM attachments WHERE account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        tx.execute(
            "DELETE FROM message_references WHERE account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        tx.execute(
            "DELETE FROM mail_decisions WHERE account_id = ?1 AND folder_path = ?2",
            params![account_id, folder_path],
        )?;
        tx.execute(
            "DELETE FROM folders WHERE account_id = ?1 AND path = ?2",
            params![account_id, folder_path],
        )?;
        tx.commit()?;
        Ok(deleted)
    }

    /// Moves the messages replying to `message_id` into `thread_id`. Returns
    /// how many rows changed thread.
    pub fn relink_replies(
        &self,
        account_id: &str,
        message_id: &str,
        thread_id: &str,
    ) -> Result<usize, MailError> {
        let conn = self.conn()?;
        relink_replies_on(&conn, account_id, message_id, thread_id)
    }

    /// Realigns stored replies whose parent is in another thread (idempotent); returns moved count.
    pub fn heal_reply_threads(&self) -> Result<usize, MailError> {
        let conn = self.conn()?;
        heal_reply_threads_on(&conn)
    }

    /// Messages of a folder, newest first. `limit <= 0` returns everything.
    pub fn messages_in_folder(
        &self,
        account_id: &str,
        folder_path: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<Message>, MailError> {
        let conn = self.read_conn()?;
        messages_in_folder_on(&conn, account_id, folder_path, limit, offset)
    }

    /// Les `limit` mails les plus récents du dossier dont le corps n'est pas
    /// stocké : la file du préchargement des corps récents.
    pub fn recent_uids_without_body(
        &self,
        account_id: &str,
        folder_path: &str,
        limit: usize,
    ) -> Result<Vec<u32>, MailError> {
        let conn = self.read_conn()?;
        let mut statement = conn.prepare(
            "SELECT uid FROM messages \
             WHERE account_id = ?1 AND folder_path = ?2 \
             AND body_text IS NULL AND body_html IS NULL \
             ORDER BY date DESC, uid DESC LIMIT ?3",
        )?;
        let rows = statement.query_map(params![account_id, folder_path, limit as i64], |row| {
            row.get::<_, u32>(0)
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /// Merged contact list across accounts (excludes own addresses; `query` matches name/email).
    pub fn contacts(&self, query: &str, limit: i64) -> Result<Vec<Contact>, MailError> {
        let conn = self.read_conn()?;
        let mut statement = conn.prepare(CONTACTS_SQL)?;
        let rows = statement.query_map(params![like_pattern(query), limit.max(0)], |row| {
            Ok(Contact {
                email: row.get(0)?,
                name: row.get(1)?,
                received: row.get(2)?,
                sent: row.get(3)?,
                last_seen: row.get(4)?,
            })
        })?;
        let mut contacts = Vec::new();
        for row in rows {
            contacts.push(row?);
        }
        Ok(contacts)
    }

    /// Mirrors CardDAV directory contacts for `account_id`, preserving `source = 'mail'` rows and counters.
    pub fn sync_directory_contacts(
        &self,
        account_id: &str,
        contacts: &[crate::carddav::Contact],
        seen_at: &str,
    ) -> Result<(), MailError> {
        let conn = self.conn()?;
        let tx = conn.unchecked_transaction()?;
        tx.execute(SWEEP_DIRECTORY_CONTACTS, params![account_id])?;
        for contact in contacts {
            let email = contact.email.trim().to_ascii_lowercase();
            if email.is_empty() || !email.contains('@') {
                continue;
            }
            let name = contact
                .name
                .as_deref()
                .map(str::trim)
                .filter(|name| !name.is_empty());
            tx.execute(DIRECTORY_CONTACT, params![account_id, email, name, seen_at])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Search over the subjects, correspondents and bodies of one account,
    /// newest first.
    pub fn search_messages(
        &self,
        account_id: &str,
        query: &str,
        limit: i64,
    ) -> Result<Vec<MessageDto>, MailError> {
        self.search(
            account_id,
            &SearchFilter {
                q: query,
                limit,
                ..SearchFilter::default()
            },
        )
    }

    /// Combined FTS5 + SQL structured search (returns filtered/unfiltered listing when `q` is empty).
    pub fn search(
        &self,
        account_id: &str,
        filter: &SearchFilter<'_>,
    ) -> Result<Vec<MessageDto>, MailError> {
        let conn = self.read_conn()?;
        let matched = fts_query(filter);
        if matched.is_none() && !filter.q.trim().is_empty() {
            return Ok(Vec::new());
        }
        let bounds = [
            ("folder_path = ", filter.folder),
            ("date >= ", filter.after),
            ("date < ", filter.before),
        ];
        let switches = [
            ("unread", filter.unread.map(i64::from)),
            ("starred", filter.starred.map(i64::from)),
            ("has_attachment", filter.has_attachment.map(i64::from)),
        ];
        let limit = if filter.limit <= 0 { -1 } else { filter.limit };
        let offset = filter.offset.max(0);
        let mut sql =
            format!("SELECT {MESSAGE_SUMMARY_COLUMNS} FROM messages WHERE account_id = ?1");
        let mut values: Vec<&dyn ToSql> = vec![&account_id];
        if let Some(matched) = &matched {
            values.push(matched);
            sql.push_str(&format!(
                " AND rowid IN (SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?{})",
                values.len()
            ));
        }
        for (column, value) in &bounds {
            if let Some(value) = value {
                values.push(value);
                sql.push_str(&format!(" AND {column}?{}", values.len()));
            }
        }
        for (column, value) in &switches {
            if let Some(value) = value {
                values.push(value);
                sql.push_str(&format!(" AND {column} = ?{}", values.len()));
            }
        }
        values.push(&limit);
        sql.push_str(&format!(
            " ORDER BY date DESC, uid DESC LIMIT ?{} OFFSET ?{}",
            values.len(),
            values.len() + 1
        ));
        values.push(&offset);
        let mut statement = conn.prepare(&sql)?;
        let rows = statement.query_map(values.as_slice(), MessageRow::read)?;
        let mut messages = Vec::new();
        for row in rows {
            messages.push(row?.into_dto()?);
        }
        let folders: HashSet<String> = messages
            .iter()
            .map(|message| message.folder_path.clone())
            .collect();
        for folder in folders {
            let uids: Vec<u32> = messages
                .iter()
                .filter(|m| m.folder_path == folder)
                .map(|m| m.uid)
                .collect();
            let mut attachments = attachments_of_on(&conn, account_id, &folder, Some(&uids))?;
            for message in messages.iter_mut().filter(|m| m.folder_path == folder) {
                message.message.attachments = attachments.remove(&message.uid).unwrap_or_default();
            }
        }
        Ok(messages)
    }

    /// Paginated threads in a folder, newest activity first (`limit <= 0` returns all).
    pub fn threads_in_folder(
        &self,
        account_id: &str,
        folder_path: &str,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<Thread>, MailError> {
        let conn = self.read_conn()?;
        let folder_role = get_folder_on(&conn, account_id, folder_path)?.map(|folder| folder.role);
        let sent = folder_role == Some(FolderRole::Sent);
        let include_sent_replies = !matches!(
            folder_role,
            Some(FolderRole::Sent | FolderRole::Trash | FolderRole::Spam | FolderRole::Drafts)
        );

        let mut statement = conn.prepare(
            "SELECT thread_id FROM messages WHERE account_id = ?1 AND folder_path = ?2 \
             GROUP BY thread_id ORDER BY MAX(date) DESC, MAX(uid) DESC LIMIT ?3 OFFSET ?4",
        )?;
        let ids: Vec<String> = statement
            .query_map(params![account_id, folder_path, limit, offset], |row| {
                row.get(0)
            })?
            .collect::<Result<_, _>>()?;
        if ids.is_empty() {
            return Ok(Vec::new());
        }

        let placeholders = vec!["?"; ids.len()].join(", ");
        let sql = format!(
            "SELECT {MESSAGE_SUMMARY_COLUMNS} FROM messages \
             WHERE account_id = ?1 AND folder_path = ?2 AND thread_id IN ({placeholders})"
        );
        let mut values: Vec<&dyn ToSql> = vec![&account_id, &folder_path];
        for id in &ids {
            values.push(id);
        }
        let mut statement = conn.prepare(&sql)?;
        let rows = statement.query_map(values.as_slice(), MessageRow::read)?;
        let mut groups: HashMap<String, Vec<MessageDto>> = HashMap::new();
        for row in rows {
            let message = row?.into_dto()?;
            groups
                .entry(message.thread_id.clone())
                .or_default()
                .push(message);
        }
        let uids: Vec<_> = groups.values().flatten().map(|mail| mail.uid).collect();
        let mut attachments = attachments_of_on(&conn, account_id, folder_path, Some(&uids))?;
        for messages in groups.values_mut() {
            for message in messages {
                message.message.attachments = attachments.remove(&message.uid).unwrap_or_default();
            }
        }

        let mut sent_replies: HashMap<String, MessageDto> = HashMap::new();
        if include_sent_replies {
            let mut sent_stmt =
                conn.prepare("SELECT path FROM folders WHERE account_id = ?1 AND role = 'sent'")?;
            let sent_folders: Vec<String> = sent_stmt
                .query_map(params![account_id], |row| row.get(0))?
                .collect::<Result<_, _>>()?;
            if !sent_folders.is_empty() {
                let folder_placeholders = vec!["?"; sent_folders.len()].join(", ");
                let reply_sql = format!(
                    "SELECT {MESSAGE_SUMMARY_COLUMNS} FROM messages \
                     WHERE account_id = ?1 AND folder_path IN ({folder_placeholders}) \
                     AND thread_id IN ({placeholders}) \
                     ORDER BY date DESC, uid DESC"
                );
                let mut reply_values: Vec<&dyn ToSql> = vec![&account_id];
                for path in &sent_folders {
                    reply_values.push(path);
                }
                for id in &ids {
                    reply_values.push(id);
                }
                let mut reply_stmt = conn.prepare(&reply_sql)?;
                let reply_rows = reply_stmt.query_map(reply_values.as_slice(), MessageRow::read)?;
                for row in reply_rows {
                    let message = row?.into_dto()?;
                    sent_replies
                        .entry(message.thread_id.clone())
                        .or_insert(message);
                }
                if !sent_replies.is_empty() {
                    for sent_folder in &sent_folders {
                        let uids: Vec<_> = sent_replies
                            .values()
                            .filter(|reply| reply.folder_path == *sent_folder)
                            .map(|reply| reply.uid)
                            .collect();
                        let mut sent_attachments =
                            attachments_of_on(&conn, account_id, sent_folder, Some(&uids))?;
                        for reply in sent_replies.values_mut() {
                            if reply.folder_path == *sent_folder {
                                reply.message.attachments =
                                    sent_attachments.remove(&reply.uid).unwrap_or_default();
                            }
                        }
                    }
                }
            }
        }

        let mut thread_labels = folder_labels_for_threads_on(&conn, account_id, folder_path, &ids)?;

        let mut threads = Vec::new();
        for id in ids {
            let Some(messages) = groups.remove(&id) else {
                continue;
            };
            if let Some(mut thread) = build_thread(account_id, id, messages, sent) {
                if let Some(reply) = sent_replies.remove(&thread.id) {
                    if reply.date >= thread.primary.date {
                        thread.sent_reply = Some(reply);
                    }
                }
                if let Some(labels) = thread_labels.remove(&thread.id) {
                    thread.labels = labels;
                }
                threads.push(thread);
            }
        }
        Ok(threads)
    }

    /// Loads every message of a thread across all folders (conversation view; preserves lazy bodies).
    pub fn thread_full(
        &self,
        account_id: &str,
        thread_id: &str,
    ) -> Result<Option<Thread>, MailError> {
        let conn = self.read_conn()?;
        let sql = format!(
            "SELECT {MESSAGE_COLUMNS} FROM messages \
             WHERE account_id = ?1 AND thread_id = ?2 ORDER BY date ASC, uid ASC"
        );
        let mut statement = conn.prepare(&sql)?;
        let rows = statement.query_map(params![account_id, thread_id], MessageRow::read)?;
        let mut messages = Vec::new();
        for row in rows {
            messages.push(row?.into_dto()?);
        }
        if messages.is_empty() {
            return Ok(None);
        }
        let folders: HashSet<String> = messages
            .iter()
            .map(|message| message.folder_path.clone())
            .collect();
        for folder in folders {
            let uids: Vec<u32> = messages
                .iter()
                .filter(|m| m.folder_path == folder)
                .map(|m| m.uid)
                .collect();
            let mut attachments = attachments_of_on(&conn, account_id, &folder, Some(&uids))?;
            for message in messages.iter_mut().filter(|m| m.folder_path == folder) {
                message.message.attachments = attachments.remove(&message.uid).unwrap_or_default();
            }
        }
        let labels = folder_labels_for_thread_full_on(&conn, account_id, thread_id)?;
        let mut thread = build_thread(account_id, thread_id.to_string(), messages, false);
        if let Some(ref mut built) = thread {
            built.labels = labels;
        }
        Ok(thread)
    }

    /// Total number of cached messages across all accounts and folders.
    pub fn message_count(&self) -> Result<usize, MailError> {
        let conn = self.read_conn()?;
        let count: i64 = conn.query_row("SELECT COUNT(*) FROM messages", [], |row| row.get(0))?;
        Ok(count.max(0) as usize)
    }

    /// Produces a consistent SQLite snapshot of the entire mail cache (safe even
    /// while WAL connections are active).
    pub fn snapshot_bytes(&self) -> Result<Vec<u8>, MailError> {
        let conn = self.conn()?;
        let temp = std::env::temp_dir().join(format!(
            "lavande-mail-snapshot-{}-{}.db",
            std::process::id(),
            rand::random::<u64>()
        ));
        let result = (|| -> Result<Vec<u8>, MailError> {
            create_private_file(&temp, &[])?;
            {
                let mut dst = Connection::open(&temp)?;
                let backup = rusqlite::backup::Backup::new(&conn, &mut dst)?;
                backup.run_to_completion(100, Duration::from_millis(5), None)?;
            }
            std::fs::read(&temp)
                .map_err(|error| MailError::Config(format!("lecture du cliché mail.db : {error}")))
        })();
        let _ = std::fs::remove_file(&temp);
        let _ = std::fs::remove_file(format!("{}-wal", temp.display()));
        let _ = std::fs::remove_file(format!("{}-shm", temp.display()));
        result
    }

    /// Restores a SQLite snapshot of `mail.db`.
    /// - `replace = true`: atomically replaces the live database via SQLite online backup.
    /// - `replace = false`: merges accounts, folders, messages, contacts, attachments and
    ///   decisions (`INSERT OR IGNORE`) and reindexes newly added rows in FTS5.
    pub fn restore_from_bytes(&self, bytes: &[u8], replace: bool) -> Result<(), MailError> {
        const SQLITE_HEADER: &[u8] = b"SQLite format 3\0";
        if bytes.len() < SQLITE_HEADER.len() || &bytes[..SQLITE_HEADER.len()] != SQLITE_HEADER {
            return Err(MailError::Config(
                "le cache mail de l'archive n'est pas une base SQLite valide".to_string(),
            ));
        }
        let temp = std::env::temp_dir().join(format!(
            "lavande-mail-restore-{}-{}.db",
            std::process::id(),
            rand::random::<u64>()
        ));
        create_private_file(&temp, bytes)?;
        let outcome = (|| -> Result<(), MailError> {
            // Valide l'intégrité minimale avant de toucher à la base active.
            let src = Connection::open(&temp)?;
            let check: String = src.query_row("PRAGMA quick_check(1)", [], |row| row.get(0))?;
            if check != "ok" {
                return Err(MailError::Config(format!(
                    "le cache mail de l'archive est corrompu ({check})"
                )));
            }
            let mut conn = self.conn()?;
            if replace {
                let backup = rusqlite::backup::Backup::new(&src, &mut conn)?;
                backup.run_to_completion(100, Duration::from_millis(5), None)?;
                drop(backup);
                drop(src);
            } else {
                add_missing_columns(&src)?;
                drop(src);
                let path_str = temp.to_string_lossy().replace('\'', "''");
                conn.execute_batch(&format!("ATTACH DATABASE '{path_str}' AS imported;"))?;
                let merge_res = (|| -> Result<(), MailError> {
                    conn.execute_batch(
                        "BEGIN IMMEDIATE;
                         INSERT OR IGNORE INTO accounts (id, label, email, pgp)
                           SELECT id, label, email, pgp FROM imported.accounts;
                         INSERT OR IGNORE INTO folders
                           (account_id, path, name, role, uidvalidity, uidnext, last_sync_at, modseq, delimiter)
                           SELECT account_id, path, name, role, uidvalidity, uidnext, last_sync_at, modseq, delimiter
                           FROM imported.folders;
                         INSERT OR IGNORE INTO messages
                           (account_id, folder_path, uid, uidvalidity, thread_id, message_id, in_reply_to,
                            references_json, from_json, to_json, cc_json, subject, date, unread, starred,
                            answered, size, pgp, preview, body_text, body_html, pgp_detail, has_attachment,
                            spam_score, spam_action, spam_symbols, forwarded_alias)
                           SELECT account_id, folder_path, uid, uidvalidity, thread_id, message_id, in_reply_to,
                            references_json, from_json, to_json, cc_json, subject, date, unread, starred,
                            answered, size, pgp, preview, body_text, body_html, pgp_detail, has_attachment,
                            spam_score, spam_action, spam_symbols, forwarded_alias
                           FROM imported.messages;
                         INSERT OR IGNORE INTO contacts
                           (account_id, email, name, received, sent, first_seen, last_seen, source)
                           SELECT account_id, email, name, received, sent, first_seen, last_seen, source
                           FROM imported.contacts;
                         INSERT OR IGNORE INTO attachments
                           (account_id, folder_path, uid, idx, filename, mime, size, inline)
                           SELECT account_id, folder_path, uid, idx, filename, mime, size, inline
                           FROM imported.attachments;
                         INSERT OR IGNORE INTO mail_decisions
                           (account_id, folder_path, uid, message_id, content_hash, schema_version, model,
                            description, category, category_conf, category_probs_json, urgency, needs_reply,
                            has_task, has_event, security, security_conf, cleanup_score, assignee,
                            assignee_conf, totp_code, totp_service, suggested_folder, suggested_folder_conf,
                            decided_at, source)
                           SELECT account_id, folder_path, uid, message_id, content_hash, schema_version, model,
                            description, category, category_conf, category_probs_json, urgency, needs_reply,
                            has_task, has_event, security, security_conf, cleanup_score, assignee,
                            assignee_conf, totp_code, totp_service, suggested_folder, suggested_folder_conf,
                            decided_at, source
                           FROM imported.mail_decisions;
                         COMMIT;",
                    )?;
                    // Réindexe les messages ajoutés dans FTS5 et l'index des références de fils.
                    backfill_search_index(&conn)?;
                    backfill_message_references(&conn)?;
                    Ok(())
                })();
                if merge_res.is_err() {
                    let _ = conn.execute_batch("ROLLBACK;");
                }
                let _ = conn.execute_batch("DETACH DATABASE imported;");
                merge_res?;
            }
            Ok(())
        })();
        let _ = std::fs::remove_file(&temp);
        let _ = std::fs::remove_file(format!("{}-wal", temp.display()));
        let _ = std::fs::remove_file(format!("{}-shm", temp.display()));
        outcome?;
        self.migrate()?;
        Ok(())
    }
}

/// Crée un fichier temporaire accessible uniquement au propriétaire (`0600` sur
/// Unix) avant d'y écrire ou d'y ouvrir un cliché non chiffré de `mail.db`.
fn create_private_file(path: &Path, bytes: &[u8]) -> Result<(), MailError> {
    use std::io::Write;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut file = opts
        .open(path)
        .map_err(|error| MailError::Config(format!("création temporaire mail.db : {error}")))?;
    if !bytes.is_empty() {
        file.write_all(bytes)
            .map_err(|error| MailError::Config(format!("écriture temporaire mail.db : {error}")))?;
    }
    Ok(())
}

/// Aggregates a thread's messages (newest first); omits sender prefix/participants for Sent listings.
fn build_thread(
    account_id: &str,
    id: String,
    mut messages: Vec<MessageDto>,
    sent: bool,
) -> Option<Thread> {
    messages.sort_by(|a, b| b.date.cmp(&a.date).then(b.uid.cmp(&a.uid)));
    let primary = messages.first().cloned()?;
    let subject = messages
        .last()
        .map(|message| message.subject.clone())
        .unwrap_or_default();
    let preview = if sent {
        primary.preview.clone()
    } else {
        format!("{} : {}", sender_label(&primary), primary.preview)
    };
    let mut participants: Vec<String> = Vec::new();
    if !sent {
        for message in &messages {
            let name = sender_name(message);
            if !name.is_empty() && !participants.contains(&name) {
                participants.push(name);
            }
        }
    }
    Some(Thread {
        account_id: account_id.to_string(),
        id,
        count: messages.len(),
        unread: messages
            .iter()
            .filter(|message| message.flags.unread)
            .count(),
        starred: messages.iter().any(|message| message.flags.starred),
        encrypted: messages
            .iter()
            .filter(|message| message.pgp == PgpState::Encrypted)
            .count(),
        attachments: messages
            .iter()
            .map(|message| message.attachments.len())
            .sum(),
        subject,
        preview,
        participants,
        messages,
        primary,
        sent_reply: None,
        labels: Vec::new(),
    })
}

fn thread_of_message_on(
    conn: &Connection,
    account_id: &str,
    message_id: &str,
) -> Result<Option<String>, MailError> {
    Ok(conn
        .query_row(
            "SELECT thread_id FROM messages \
             WHERE account_id = ?1 AND message_id = ?2 LIMIT 1",
            params![account_id, message_id],
            |row| row.get(0),
        )
        .optional()?)
}

fn rethread_on(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
    uid: u32,
    thread_id: &str,
) -> Result<bool, MailError> {
    let updated = conn.execute(
        "UPDATE messages SET thread_id = ?4 \
         WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3 AND thread_id IS NOT ?4",
        params![account_id, folder_path, uid, thread_id],
    )?;
    Ok(updated > 0)
}

fn sync_message_references(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
    uid: u32,
    references: &[String],
) -> Result<(), MailError> {
    let mut del = conn.prepare_cached(
        "DELETE FROM message_references WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
    )?;
    del.execute(params![account_id, folder_path, uid])?;
    if references.is_empty() {
        return Ok(());
    }
    let mut ins = conn.prepare_cached(
        "INSERT OR IGNORE INTO message_references (account_id, ref_message_id, folder_path, uid) \
         VALUES (?1, ?2, ?3, ?4)",
    )?;
    for reference in references {
        if !reference.is_empty() {
            ins.execute(params![account_id, reference, folder_path, uid])?;
        }
    }
    Ok(())
}

fn backfill_message_references(conn: &Connection) -> Result<(), MailError> {
    conn.execute(
        "INSERT OR IGNORE INTO message_references (account_id, ref_message_id, folder_path, uid) \
         SELECT m.account_id, j.value, m.folder_path, m.uid \
         FROM messages m, json_each(m.references_json) AS j \
         WHERE m.references_json IS NOT NULL AND m.references_json <> '[]' \
           AND j.value IS NOT NULL AND j.value <> ''",
        [],
    )?;
    Ok(())
}

fn relink_replies_on(
    conn: &Connection,
    account_id: &str,
    message_id: &str,
    thread_id: &str,
) -> Result<usize, MailError> {
    let mut by_in_reply_to = conn.prepare_cached(
        "UPDATE messages SET thread_id = ?3 \
         WHERE account_id = ?1 AND in_reply_to = ?2 AND thread_id IS NOT ?3",
    )?;
    let mut updated = by_in_reply_to.execute(params![account_id, message_id, thread_id])?;

    let mut by_reference = conn.prepare_cached(
        "UPDATE messages SET thread_id = ?3 \
         WHERE (account_id, folder_path, uid) IN (\
             SELECT account_id, folder_path, uid FROM message_references \
             WHERE account_id = ?1 AND ref_message_id = ?2) \
         AND thread_id IS NOT ?3",
    )?;
    updated += by_reference.execute(params![account_id, message_id, thread_id])?;
    Ok(updated)
}

fn heal_reply_threads_on(conn: &Connection) -> Result<usize, MailError> {
    let split: Vec<(String, String, u32, Option<String>, String)> = {
        let mut statement = conn.prepare(
            "SELECT m.account_id, m.folder_path, m.uid, m.message_id, m.in_reply_to \
             FROM messages m WHERE m.in_reply_to IS NOT NULL AND m.in_reply_to <> '' \
             AND EXISTS (SELECT 1 FROM messages p WHERE p.account_id = m.account_id \
                 AND p.message_id = m.in_reply_to AND p.thread_id IS NOT m.thread_id)",
        )?;
        let rows = statement.query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })?;
        rows.collect::<rusqlite::Result<Vec<_>>>()?
    };
    for (account_id, folder_path, uid, message_id, in_reply_to) in &split {
        let Some(parent_thread) = thread_of_message_on(conn, account_id, in_reply_to)? else {
            continue;
        };
        rethread_on(conn, account_id, folder_path, *uid, &parent_thread)?;
        if let Some(message_id) = message_id {
            relink_replies_on(conn, account_id, message_id, &parent_thread)?;
        }
    }
    Ok(split.len())
}

fn get_folder_on(
    conn: &Connection,
    account_id: &str,
    path: &str,
) -> Result<Option<Folder>, MailError> {
    conn.query_row(
        "SELECT account_id, path, name, role, uidvalidity, uidnext, last_sync_at, modseq, \
         delimiter, color, text_color FROM folders WHERE account_id = ?1 AND path = ?2",
        params![account_id, path],
        FolderRow::read,
    )
    .optional()?
    .map(FolderRow::into_folder)
    .transpose()
}

/// Libellés colorés (dossiers `role = 'other'` avec `color IS NOT NULL`) portés
/// par les fils d'une page, en joignant les copies du même `message_id` dans
/// les autres dossiers du compte.
fn folder_labels_for_threads_on(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
    thread_ids: &[String],
) -> Result<HashMap<String, Vec<FolderLabel>>, MailError> {
    if thread_ids.is_empty() {
        return Ok(HashMap::new());
    }
    let placeholders = vec!["?"; thread_ids.len()].join(", ");
    let sql = format!(
        "SELECT DISTINCT m1.thread_id, f.path, f.name, f.color, f.text_color \
         FROM messages m1 \
         JOIN messages m2 \
           ON m2.account_id = m1.account_id \
          AND m2.message_id = m1.message_id \
          AND m2.folder_path != m1.folder_path \
         JOIN folders f \
           ON f.account_id = m2.account_id \
          AND f.path = m2.folder_path \
         WHERE m1.account_id = ?1 \
           AND m1.folder_path = ?2 \
           AND m1.message_id IS NOT NULL \
           AND m1.thread_id IN ({placeholders}) \
           AND f.role = 'other' \
           AND f.color IS NOT NULL \
         ORDER BY f.name COLLATE NOCASE ASC"
    );
    let mut values: Vec<&dyn ToSql> = vec![&account_id, &folder_path];
    for id in thread_ids {
        values.push(id);
    }
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(values.as_slice(), |row| {
        Ok((
            row.get::<_, String>(0)?,
            FolderLabel {
                path: row.get(1)?,
                name: row.get(2)?,
                color: row.get(3)?,
                text_color: row.get(4)?,
            },
        ))
    })?;
    let mut out: HashMap<String, Vec<FolderLabel>> = HashMap::new();
    for row in rows {
        let (thread_id, label) = row?;
        out.entry(thread_id).or_default().push(label);
    }
    Ok(out)
}

/// Tous les libellés colorés (`role = 'other'` et `color IS NOT NULL`) portant
/// au moins un message de `thread_id`.
fn folder_labels_for_thread_full_on(
    conn: &Connection,
    account_id: &str,
    thread_id: &str,
) -> Result<Vec<FolderLabel>, MailError> {
    let mut stmt = conn.prepare(
        "SELECT DISTINCT f.path, f.name, f.color, f.text_color \
         FROM messages m \
         JOIN folders f \
           ON f.account_id = m.account_id \
          AND f.path = m.folder_path \
         WHERE m.account_id = ?1 \
           AND m.thread_id = ?2 \
           AND f.role = 'other' \
           AND f.color IS NOT NULL \
         ORDER BY f.name COLLATE NOCASE ASC",
    )?;
    let rows = stmt.query_map(params![account_id, thread_id], |row| {
        Ok(FolderLabel {
            path: row.get(0)?,
            name: row.get(1)?,
            color: row.get(2)?,
            text_color: row.get(3)?,
        })
    })?;
    let mut labels = Vec::new();
    for row in rows {
        labels.push(row?);
    }
    Ok(labels)
}

fn messages_in_folder_on(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
    limit: i64,
    offset: i64,
) -> Result<Vec<Message>, MailError> {
    let sql = format!(
        "SELECT {MESSAGE_COLUMNS} FROM messages \
         WHERE account_id = ?1 AND folder_path = ?2 \
         ORDER BY date DESC, uid DESC LIMIT ?3 OFFSET ?4"
    );
    let mut statement = conn.prepare(&sql)?;
    let rows = statement.query_map(
        params![account_id, folder_path, limit, offset],
        MessageRow::read,
    )?;
    let mut messages = Vec::new();
    for row in rows {
        messages.push(row?.into_message()?);
    }
    let uids: Vec<u32> = messages.iter().map(|m| m.uid).collect();
    let mut attachments = attachments_of_on(conn, account_id, folder_path, Some(&uids))?;
    for message in &mut messages {
        message.attachments = attachments.remove(&message.uid).unwrap_or_default();
    }
    Ok(messages)
}

fn insert_attachments(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
    uid: u32,
    attachments: &[AttachmentMeta],
) -> Result<(), MailError> {
    for (index, attachment) in attachments.iter().enumerate() {
        conn.execute(
            "INSERT INTO attachments (account_id, folder_path, uid, idx, filename, mime, \
             size, inline) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                account_id,
                folder_path,
                uid,
                index as i64,
                attachment.filename,
                attachment.mime,
                attachment.size as i64,
                attachment.inline,
            ],
        )?;
    }
    Ok(())
}

fn attachments_of_on(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
    uids: Option<&[u32]>,
) -> Result<HashMap<u32, Vec<AttachmentMeta>>, MailError> {
    let mut values: Vec<&dyn ToSql> = vec![&account_id, &folder_path];
    let json;
    let filter = match uids {
        Some([]) => return Ok(HashMap::new()),
        Some(uids) => {
            json = serde_json::to_string(uids)?;
            values.push(&json);
            "AND uid IN (SELECT value FROM json_each(?3))"
        }
        None => "",
    };
    let mut statement = conn.prepare(&format!(
        "SELECT uid, filename, mime, size, inline FROM attachments \
         WHERE account_id = ?1 AND folder_path = ?2 {filter} ORDER BY uid, idx"
    ))?;
    let rows = statement.query_map(values.as_slice(), |row| {
        Ok((
            row.get::<_, u32>(0)?,
            AttachmentMeta {
                filename: row.get(1)?,
                mime: row.get(2)?,
                size: row.get::<_, i64>(3)? as u64,
                inline: row.get(4)?,
            },
        ))
    })?;
    let mut attachments: HashMap<u32, Vec<AttachmentMeta>> = HashMap::new();
    for row in rows {
        let (uid, attachment) = row?;
        attachments.entry(uid).or_default().push(attachment);
    }
    Ok(attachments)
}

fn delete_messages_on(
    tx: &rusqlite::Transaction<'_>,
    account_id: &str,
    folder_path: &str,
    uids: &[u32],
) -> Result<usize, MailError> {
    if uids.is_empty() {
        return Ok(0);
    }
    let mut deleted = 0;
    for batch in uids.chunks(SQL_CHUNK) {
        let placeholders = vec!["?"; batch.len()].join(", ");
        let mut values: Vec<&dyn ToSql> = vec![&account_id, &folder_path];
        values.extend(batch.iter().map(|uid| uid as &dyn ToSql));
        drop_search_index(
            tx,
            &format!("account_id = ?1 AND folder_path = ?2 AND uid IN ({placeholders})"),
            values.as_slice(),
        )?;
        deleted += tx.execute(
            &format!(
                "DELETE FROM messages WHERE account_id = ?1 AND folder_path = ?2 \
                 AND uid IN ({placeholders})"
            ),
            values.as_slice(),
        )?;
        tx.execute(
            &format!(
                "DELETE FROM attachments WHERE account_id = ?1 AND folder_path = ?2 \
                 AND uid IN ({placeholders})"
            ),
            values.as_slice(),
        )?;
        tx.execute(
            &format!(
                "DELETE FROM message_references WHERE account_id = ?1 AND folder_path = ?2 \
                 AND uid IN ({placeholders})"
            ),
            values.as_slice(),
        )?;
    }
    Ok(deleted)
}

struct FolderRow {
    account_id: String,
    path: String,
    name: String,
    role: String,
    uidvalidity: u32,
    uidnext: u32,
    last_sync_at: Option<String>,
    modseq: Option<u64>,
    delimiter: Option<String>,
    color: Option<String>,
    text_color: Option<String>,
}

impl FolderRow {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            account_id: row.get(0)?,
            path: row.get(1)?,
            name: row.get(2)?,
            role: row.get(3)?,
            uidvalidity: row.get(4)?,
            uidnext: row.get(5)?,
            last_sync_at: row.get(6)?,
            modseq: row.get(7)?,
            delimiter: row.get(8)?,
            color: row.get(9)?,
            text_color: row.get(10)?,
        })
    }

    fn into_folder(self) -> Result<Folder, MailError> {
        Ok(Folder {
            account_id: self.account_id,
            path: self.path,
            name: self.name,
            role: FolderRole::from_db(&self.role),
            uidvalidity: self.uidvalidity,
            uidnext: self.uidnext,
            last_sync_at: parse_date(self.last_sync_at.as_deref())?,
            modseq: self.modseq,
            delimiter: self.delimiter,
            color: self.color,
            text_color: self.text_color,
        })
    }
}

struct MessageRow {
    account_id: String,
    folder_path: String,
    uid: u32,
    uidvalidity: u32,
    thread_id: String,
    message_id: Option<String>,
    in_reply_to: Option<String>,
    references_json: String,
    from_json: String,
    to_json: String,
    cc_json: String,
    subject: String,
    date: Option<String>,
    unread: bool,
    starred: bool,
    answered: bool,
    size: u32,
    pgp: String,
    preview: String,
    body_text: Option<String>,
    body_html: Option<String>,
    pgp_detail: Option<String>,
    spam_score: Option<f64>,
    spam_action: Option<String>,
    spam_symbols: Option<String>,
    forwarded_alias: Option<String>,
}

impl MessageRow {
    fn read(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            account_id: row.get(0)?,
            folder_path: row.get(1)?,
            uid: row.get(2)?,
            uidvalidity: row.get(3)?,
            thread_id: row.get(4)?,
            message_id: row.get(5)?,
            in_reply_to: row.get(6)?,
            references_json: row.get(7)?,
            from_json: row.get(8)?,
            to_json: row.get(9)?,
            cc_json: row.get(10)?,
            subject: row.get(11)?,
            date: row.get(12)?,
            unread: row.get(13)?,
            starred: row.get(14)?,
            answered: row.get(15)?,
            size: row.get(16)?,
            pgp: row.get(17)?,
            preview: row.get(18)?,
            body_text: row.get(19)?,
            body_html: row.get(20)?,
            pgp_detail: row.get(21)?,
            spam_score: row.get(22)?,
            spam_action: row.get(23)?,
            spam_symbols: row.get(24)?,
            forwarded_alias: row.get(25)?,
        })
    }

    fn into_dto(self) -> Result<MessageDto, MailError> {
        let umbra = self
            .forwarded_alias
            .as_deref()
            .and_then(|json| serde_json::from_str::<crate::model::ForwardedAlias>(json).ok());
        let message = self.into_message()?;
        let umbra = umbra.filter(|hint| hint.email.eq_ignore_ascii_case(&message.from.email));
        Ok(MessageDto { message, umbra })
    }

    fn into_message(self) -> Result<Message, MailError> {
        Ok(Message {
            account_id: self.account_id,
            folder_path: self.folder_path,
            uid: self.uid,
            uidvalidity: self.uidvalidity,
            thread_id: self.thread_id,
            message_id: self.message_id,
            in_reply_to: self.in_reply_to,
            references: from_json(&self.references_json)?,
            from: from_json(&self.from_json)?,
            to: from_json(&self.to_json)?,
            cc: from_json(&self.cc_json)?,
            subject: self.subject,
            date: parse_date(self.date.as_deref())?,
            flags: Flags {
                unread: self.unread,
                starred: self.starred,
                answered: self.answered,
            },
            size: self.size,
            pgp: PgpState::from_db(&self.pgp),
            pgp_detail: from_json(self.pgp_detail.as_deref().unwrap_or_default())?,
            preview: self.preview,
            body_text: self.body_text,
            body_html: self.body_html,
            spam_score: self.spam_score,
            spam_action: self.spam_action,
            spam_symbols: self
                .spam_symbols
                .as_deref()
                .and_then(|json| serde_json::from_str(json).ok())
                .unwrap_or_default(),
            attachments: Vec::new(),
        })
    }
}

/// Search parameters (`after` inclusive, `before` exclusive, RFC 3339).
#[derive(Clone, Debug, Default)]
pub struct SearchFilter<'a> {
    pub q: &'a str,
    pub folder: Option<&'a str>,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub subject: Option<&'a str>,
    pub unread: Option<bool>,
    pub starred: Option<bool>,
    pub has_attachment: Option<bool>,
    pub before: Option<&'a str>,
    pub after: Option<&'a str>,
    pub limit: i64,
    pub offset: i64,
}

/// Builds a quoted-prefix FTS5 query so user punctuation cannot inject FTS5 syntax.
fn fts_query(filter: &SearchFilter<'_>) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    if let Some(tokens) = match_tokens(filter.q) {
        parts.push(format!("({tokens})"));
    }
    for (column, value) in [
        ("subject", filter.subject),
        ("sender", filter.from),
        ("recipients", filter.to),
    ] {
        if let Some(tokens) = value.and_then(match_tokens) {
            parts.push(format!("{column} : ({tokens})"));
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join(" AND "))
}

/// The words of a text, each as a quoted FTS5 prefix phrase and joined by
/// `AND`; `None` when the text holds no word at all.
fn match_tokens(text: &str) -> Option<String> {
    let tokens: Vec<String> = text
        .split(|character: char| !character.is_alphanumeric())
        .filter(|token| !token.is_empty())
        .map(|token| format!("\"{token}\"*"))
        .collect();
    if tokens.is_empty() {
        return None;
    }
    Some(tokens.join(" AND "))
}

/// Rewrites the FTS5 row for `rowid` (single write path; evicted bodies stop matching).
fn index_message(conn: &Connection, rowid: i64) -> Result<(), MailError> {
    conn.execute("DELETE FROM messages_fts WHERE rowid = ?1", params![rowid])?;
    let row = conn
        .query_row(
            "SELECT subject, from_json, to_json, cc_json, body_text FROM messages \
             WHERE rowid = ?1",
            params![rowid],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, Option<String>>(4)?,
                ))
            },
        )
        .optional()?;
    let Some((subject, from_json, to_json, cc_json, body)) = row else {
        return Ok(());
    };
    let sender = sender_text(&from_json)?;
    let recipients = [addresses_text(&to_json)?, addresses_text(&cc_json)?].join(" ");
    conn.execute(
        "INSERT INTO messages_fts (rowid, subject, sender, recipients, body) \
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![rowid, subject, sender, recipients, body.unwrap_or_default()],
    )?;
    Ok(())
}

/// "name email" of a stored `from_json`, empty when the sender is unknown.
fn sender_text(raw: &str) -> Result<String, MailError> {
    let sender: Address = from_json(raw)?;
    Ok([sender.name.unwrap_or_default(), sender.email]
        .join(" ")
        .trim()
        .to_string())
}

/// "name email" of every stored recipient of `to_json` or `cc_json`.
fn addresses_text(raw: &str) -> Result<String, MailError> {
    let addresses: Vec<Address> = from_json(raw)?;
    Ok(addresses
        .iter()
        .map(|address| {
            [
                address.name.clone().unwrap_or_default(),
                address.email.clone(),
            ]
            .join(" ")
            .trim()
            .to_string()
        })
        .collect::<Vec<_>>()
        .join(" "))
}

/// The `messages.rowid` the FTS index keys on. Read after the write: an upsert
/// that took the `UPDATE` path gets no `last_insert_rowid`.
fn rowid_of(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
    uid: u32,
) -> Result<i64, MailError> {
    conn.query_row(
        "SELECT rowid FROM messages WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
        params![account_id, folder_path, uid],
        |row| row.get(0),
    )
    .map_err(Into::into)
}

/// Drops the index entries of the messages `condition` selects, before the rows
/// themselves go: the index is keyed by `messages.rowid`, which dies with them.
fn drop_search_index(
    conn: &Connection,
    condition: &str,
    values: &[&dyn ToSql],
) -> Result<(), MailError> {
    conn.execute(
        &format!(
            "DELETE FROM messages_fts WHERE rowid IN \
             (SELECT rowid FROM messages WHERE {condition})"
        ),
        values,
    )?;
    Ok(())
}

/// Fills `has_attachment` for the mailboxes written before the column existed:
/// what was opened carries its stored attachments, what never was stays `0`.
fn backfill_attachment_flags(conn: &Connection) -> Result<(), MailError> {
    conn.execute(
        "UPDATE messages SET has_attachment = 1 WHERE has_attachment = 0 \
         AND EXISTS (SELECT 1 FROM attachments WHERE \
             attachments.account_id = messages.account_id \
             AND attachments.folder_path = messages.folder_path \
             AND attachments.uid = messages.uid)",
        [],
    )?;
    Ok(())
}

/// Indexes a mailbox written before the index existed, rowid batch after rowid
/// batch.
fn backfill_search_index(conn: &Connection) -> Result<(), MailError> {
    let mut last = 0;
    loop {
        let rowids: Vec<i64> = {
            let mut statement = conn
                .prepare("SELECT rowid FROM messages WHERE rowid > ?1 ORDER BY rowid LIMIT ?2")?;
            let rows = statement
                .query_map(params![last, REINDEX_BATCH], |row| row.get(0))?
                .collect::<Result<_, _>>()?;
            rows
        };
        let Some(batch_end) = rowids.last() else {
            return Ok(());
        };
        last = *batch_end;
        for rowid in rowids {
            index_message(conn, rowid)?;
        }
    }
}

const CONTACTS_SQL: &str = "\
     SELECT contacts.email, \
     (SELECT name FROM contacts AS named WHERE named.email = contacts.email \
     AND named.name IS NOT NULL AND named.name <> '' \
     ORDER BY named.last_seen DESC LIMIT 1) AS name, \
     SUM(contacts.received), SUM(contacts.sent), MAX(contacts.last_seen) \
     FROM contacts \
     WHERE contacts.email NOT IN \
     (SELECT lower(email) FROM accounts WHERE email IS NOT NULL AND email <> '') \
     AND (lower(contacts.email) LIKE ?1 ESCAPE '\\' \
     OR lower(COALESCE(contacts.name, '')) LIKE ?1 ESCAPE '\\') \
     GROUP BY contacts.email \
     ORDER BY SUM(contacts.received) + SUM(contacts.sent) DESC, \
     MAX(contacts.last_seen) DESC, contacts.email \
     LIMIT ?2";

const DIRECTORY_CONTACT: &str = "\
     INSERT INTO contacts (account_id, email, name, received, sent, first_seen, last_seen, source) \
     VALUES (?1, ?2, ?3, 0, 0, ?4, ?4, 'carddav') \
     ON CONFLICT(account_id, email) DO UPDATE SET \
     name = COALESCE(NULLIF(excluded.name, ''), contacts.name), \
     last_seen = excluded.last_seen \
     WHERE contacts.source = 'carddav'";

/// Drops untouched directory rows before re-mirroring CardDAV entries.
const SWEEP_DIRECTORY_CONTACTS: &str = "\
     DELETE FROM contacts \
     WHERE account_id = ?1 AND source = 'carddav' \
     AND received = 0 AND sent = 0";

/// Upserts a mail contact; name only advances when `last_seen` moves forward.
const BUMP_CONTACT: &str = "\
     INSERT INTO contacts (account_id, email, name, received, sent, first_seen, last_seen, source) \
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6, 'mail') \
     ON CONFLICT(account_id, email) DO UPDATE SET \
     received = contacts.received + excluded.received, \
     sent = contacts.sent + excluded.sent, \
     name = CASE \
         WHEN excluded.last_seen IS NULL THEN contacts.name \
         WHEN contacts.last_seen IS NULL OR excluded.last_seen >= contacts.last_seen \
             THEN COALESCE(excluded.name, contacts.name) \
         ELSE contacts.name END, \
     first_seen = COALESCE(contacts.first_seen, excluded.first_seen), \
     last_seen = CASE \
         WHEN contacts.last_seen IS NULL THEN excluded.last_seen \
         WHEN excluded.last_seen IS NULL THEN contacts.last_seen \
         ELSE MAX(contacts.last_seen, excluded.last_seen) END";

/// Records sender (received) or recipients (sent) into `contacts`; ignores drafts/spam/trash.
fn collect_contacts(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
    sender: &Address,
    recipients: &[Address],
    copies: &[Address],
    seen: Option<&str>,
) -> Result<(), MailError> {
    let Some((received, own)) = contact_scope(conn, account_id, folder_path)? else {
        return Ok(());
    };
    let addresses: Vec<&Address> = if received {
        vec![sender]
    } else {
        recipients.iter().chain(copies.iter()).collect()
    };
    let mut statement = conn.prepare(BUMP_CONTACT)?;
    let mut done = HashSet::new();
    for address in addresses {
        let email = normalize_email(&address.email);
        if email.is_empty() || Some(email.as_str()) == own.as_deref() || !done.insert(email.clone())
        {
            continue;
        }
        let name = address
            .name
            .as_deref()
            .map(str::trim)
            .filter(|name| !name.is_empty());
        let (received, sent) = if received { (1, 0) } else { (0, 1) };
        statement.execute(params![account_id, email, name, received, sent, seen])?;
    }
    Ok(())
}

fn contact_scope(
    conn: &Connection,
    account_id: &str,
    folder_path: &str,
) -> Result<Option<(bool, Option<String>)>, MailError> {
    let row = conn
        .query_row(
            "SELECT folders.role, accounts.email FROM folders \
             JOIN accounts ON accounts.id = folders.account_id \
             WHERE folders.account_id = ?1 AND folders.path = ?2",
            params![account_id, folder_path],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()?;
    let Some((role, own)) = row else {
        return Ok(None);
    };
    let received = match FolderRole::from_db(role.as_deref().unwrap_or_default()) {
        FolderRole::Sent => false,
        FolderRole::Drafts | FolderRole::Spam | FolderRole::Trash => return Ok(None),
        _ => true,
    };
    let own = own
        .map(|email| normalize_email(&email))
        .filter(|email| !email.is_empty());
    Ok(Some((received, own)))
}

/// Rebuilds mail contacts in rowid batches during migration (preserves CardDAV entries).
fn backfill_contacts(conn: &Connection) -> Result<(), MailError> {
    let tx = conn.unchecked_transaction()?;
    let conn = &tx;
    conn.execute("DELETE FROM contacts WHERE source = 'mail'", [])?;
    let mut last = 0;
    loop {
        let rows: Vec<ContactRow> = {
            let mut statement = conn.prepare(
                "SELECT rowid, account_id, folder_path, from_json, to_json, cc_json, date \
                 FROM messages WHERE rowid > ?1 ORDER BY rowid LIMIT ?2",
            )?;
            let rows = statement
                .query_map(params![last, REINDEX_BATCH], |row| {
                    Ok(ContactRow {
                        rowid: row.get(0)?,
                        account_id: row.get(1)?,
                        folder_path: row.get(2)?,
                        sender: row.get(3)?,
                        recipients: row.get(4)?,
                        copies: row.get(5)?,
                        seen: row.get(6)?,
                    })
                })?
                .collect::<Result<_, _>>()?;
            rows
        };
        let Some(batch_end) = rows.last().map(|row| row.rowid) else {
            tx.commit()?;
            return Ok(());
        };
        last = batch_end;
        for row in rows {
            let ContactRow {
                account_id,
                folder_path,
                sender,
                recipients,
                copies,
                seen,
                ..
            } = row;
            let (Some(sender), Some(recipients), Some(copies)) = (sender, recipients, copies)
            else {
                continue;
            };
            let sender: Address = from_json(&sender)?;
            let recipients: Vec<Address> = from_json(&recipients)?;
            let copies: Vec<Address> = from_json(&copies)?;
            collect_contacts(
                conn,
                &account_id,
                &folder_path,
                &sender,
                &recipients,
                &copies,
                seen.as_deref(),
            )?;
        }
    }
}

struct ContactRow {
    rowid: i64,
    account_id: String,
    folder_path: String,
    sender: Option<String>,
    recipients: Option<String>,
    copies: Option<String>,
    seen: Option<String>,
}

fn normalize_email(email: &str) -> String {
    email.trim().to_lowercase()
}

/// The `LIKE` pattern of a free-text query: its `%`, `_` and escape character
/// are neutralised, the text itself is matched case-insensitively.
fn like_pattern(query: &str) -> String {
    let mut pattern = String::from("%");
    for character in query.trim().to_lowercase().chars() {
        if matches!(character, '%' | '_' | '\\') {
            pattern.push('\\');
        }
        pattern.push(character);
    }
    pattern.push('%');
    pattern
}

fn to_json<T: Serialize>(value: &T) -> Result<String, MailError> {
    Ok(serde_json::to_string(value)?)
}

fn to_json_option<T: Serialize>(value: &Option<T>) -> Result<Option<String>, MailError> {
    value.as_ref().map(to_json).transpose()
}

/// Adds columns introduced in newer schemas (left `NULL` for existing rows).
fn add_missing_columns(conn: &Connection) -> Result<(), MailError> {
    if !column_exists(conn, "messages", "pgp_detail")? {
        conn.execute("ALTER TABLE messages ADD COLUMN pgp_detail TEXT", [])?;
    }
    if !column_exists(conn, "folders", "modseq")? {
        conn.execute("ALTER TABLE folders ADD COLUMN modseq INTEGER", [])?;
    }
    if !column_exists(conn, "folders", "delimiter")? {
        conn.execute("ALTER TABLE folders ADD COLUMN delimiter TEXT", [])?;
    }
    if !column_exists(conn, "folders", "color")? {
        conn.execute("ALTER TABLE folders ADD COLUMN color TEXT", [])?;
    }
    if !column_exists(conn, "folders", "text_color")? {
        conn.execute("ALTER TABLE folders ADD COLUMN text_color TEXT", [])?;
    }
    if !column_exists(conn, "messages", "has_attachment")? {
        conn.execute(
            "ALTER TABLE messages ADD COLUMN has_attachment INTEGER NOT NULL DEFAULT 0",
            [],
        )?;
    }
    if !column_exists(conn, "messages", "spam_score")? {
        conn.execute("ALTER TABLE messages ADD COLUMN spam_score REAL", [])?;
    }
    if !column_exists(conn, "messages", "spam_action")? {
        conn.execute("ALTER TABLE messages ADD COLUMN spam_action TEXT", [])?;
    }
    if !column_exists(conn, "messages", "spam_symbols")? {
        conn.execute("ALTER TABLE messages ADD COLUMN spam_symbols TEXT", [])?;
    }
    if !column_exists(conn, "messages", "forwarded_alias")? {
        conn.execute("ALTER TABLE messages ADD COLUMN forwarded_alias TEXT", [])?;
    }
    if !column_exists(conn, "accounts", "pgp")? {
        conn.execute(
            "ALTER TABLE accounts ADD COLUMN pgp INTEGER NOT NULL DEFAULT 1",
            [],
        )?;
    }
    if table_exists(conn, "mail_decisions")?
        && !column_exists(conn, "mail_decisions", "description")?
    {
        conn.execute("ALTER TABLE mail_decisions ADD COLUMN description TEXT", [])?;
    }
    Ok(())
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, MailError> {
    let found: i64 = conn.query_row(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
        params![table],
        |row| row.get(0),
    )?;
    Ok(found > 0)
}

fn column_exists(conn: &Connection, table: &str, column: &str) -> Result<bool, MailError> {
    let mut statement = conn.prepare(&format!("PRAGMA table_info({table})"))?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        if row.get::<_, String>(1)? == column {
            return Ok(true);
        }
    }
    Ok(false)
}

fn from_json<T: DeserializeOwned + Default>(raw: &str) -> Result<T, MailError> {
    if raw.is_empty() {
        return Ok(T::default());
    }
    Ok(serde_json::from_str(raw)?)
}

fn format_date(date: DateTime<Utc>) -> String {
    date.to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn parse_date(raw: Option<&str>) -> Result<Option<DateTime<Utc>>, MailError> {
    raw.map(|value| {
        DateTime::parse_from_rfc3339(value)
            .map(|date| date.with_timezone(&Utc))
            .map_err(|error| MailError::InvalidData(format!("invalid date: {error}")))
    })
    .transpose()
}

fn uid_key(
    account_id: &str,
    folder_path: &str,
    generation: u32,
    uid: u32,
) -> (String, String, u32, u32) {
    (
        account_id.to_string(),
        folder_path.to_string(),
        generation,
        uid,
    )
}

fn require_one(changed: usize, what: &str) -> Result<(), MailError> {
    if changed == 0 {
        return Err(MailError::InvalidData(format!("{what} not found")));
    }
    Ok(())
}

fn sender_name(message: &Message) -> String {
    match &message.from.name {
        Some(name) if !name.is_empty() => name.clone(),
        _ => message.from.email.clone(),
    }
}

fn sender_label(message: &Message) -> String {
    let name = sender_name(message);
    match name.split_whitespace().next() {
        Some(first) => first.to_string(),
        None => String::new(),
    }
}

const DECISION_COLUMNS: &str = "account_id, folder_path, uid, message_id, content_hash, \
    schema_version, model, description, category, category_conf, category_probs_json, urgency, \
    needs_reply, has_task, has_event, security, security_conf, cleanup_score, assignee, \
    assignee_conf, totp_code, totp_service, suggested_folder, suggested_folder_conf, decided_at, \
    source";

fn decision_from_row(row: &Row<'_>) -> Result<MailDecision, rusqlite::Error> {
    let probs_raw: String = row.get(10)?;
    let category_probs: HashMap<String, f64> = serde_json::from_str(&probs_raw).unwrap_or_default();
    Ok(MailDecision {
        account_id: row.get(0)?,
        folder_path: row.get(1)?,
        uid: row.get(2)?,
        message_id: row.get(3)?,
        content_hash: row.get(4)?,
        schema_version: row.get(5)?,
        model: row.get(6)?,
        description: row.get(7)?,
        category: row.get(8)?,
        category_conf: row.get(9)?,
        category_probs,
        urgency: row.get(11)?,
        needs_reply: row.get(12)?,
        has_task: row.get(13)?,
        has_event: row.get(14)?,
        security: row.get(15)?,
        security_conf: row.get(16)?,
        cleanup_score: row.get(17)?,
        assignee: row.get(18)?,
        assignee_conf: row.get(19)?,
        totp_code: row.get(20)?,
        totp_service: row.get(21)?,
        suggested_folder: row.get(22)?,
        suggested_folder_conf: row.get(23)?,
        decided_at: row.get(24)?,
        source: row.get(25)?,
    })
}

impl Store {
    pub fn upsert_decision(&self, decision: &MailDecision) -> Result<(), MailError> {
        let conn = self.conn()?;
        let probs_json = serde_json::to_string(&decision.category_probs)?;
        conn.execute(
            "INSERT INTO mail_decisions ( \
                 account_id, folder_path, uid, message_id, content_hash, schema_version, model, \
                 description, category, category_conf, category_probs_json, urgency, needs_reply, \
                 has_task, has_event, security, security_conf, cleanup_score, assignee, \
                 assignee_conf, totp_code, totp_service, suggested_folder, suggested_folder_conf, \
                 decided_at, source \
             ) VALUES ( \
                 ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, \
                 ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26 \
             ) \
             ON CONFLICT(account_id, folder_path, uid) DO UPDATE SET \
                 message_id = excluded.message_id, \
                 content_hash = excluded.content_hash, \
                 schema_version = excluded.schema_version, \
                 model = excluded.model, \
                 description = COALESCE(excluded.description, mail_decisions.description), \
                 category = excluded.category, \
                 category_conf = excluded.category_conf, \
                 category_probs_json = excluded.category_probs_json, \
                 urgency = excluded.urgency, \
                 needs_reply = excluded.needs_reply, \
                 has_task = excluded.has_task, \
                 has_event = excluded.has_event, \
                 security = excluded.security, \
                 security_conf = excluded.security_conf, \
                 cleanup_score = excluded.cleanup_score, \
                 assignee = excluded.assignee, \
                 assignee_conf = excluded.assignee_conf, \
                 totp_code = excluded.totp_code, \
                 totp_service = excluded.totp_service, \
                 suggested_folder = COALESCE(excluded.suggested_folder, mail_decisions.suggested_folder), \
                 suggested_folder_conf = COALESCE(excluded.suggested_folder_conf, mail_decisions.suggested_folder_conf), \
                 decided_at = excluded.decided_at, \
                 source = excluded.source",
            params![
                decision.account_id,
                decision.folder_path,
                decision.uid,
                decision.message_id,
                decision.content_hash,
                decision.schema_version,
                decision.model,
                decision.description,
                decision.category,
                decision.category_conf,
                probs_json,
                decision.urgency,
                decision.needs_reply,
                decision.has_task,
                decision.has_event,
                decision.security,
                decision.security_conf,
                decision.cleanup_score,
                decision.assignee,
                decision.assignee_conf,
                decision.totp_code,
                decision.totp_service,
                decision.suggested_folder,
                decision.suggested_folder_conf,
                decision.decided_at,
                decision.source,
            ],
        )?;
        Ok(())
    }

    pub fn get_decision(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
    ) -> Result<Option<MailDecision>, MailError> {
        let conn = self.read_conn()?;
        let sql = format!(
            "SELECT {DECISION_COLUMNS} FROM mail_decisions \
             WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3"
        );
        conn.query_row(
            &sql,
            params![account_id, folder_path, uid],
            decision_from_row,
        )
        .optional()
        .map_err(MailError::from)
    }

    /// Loads decisions for a batch of UIDs in a single query instead of N+1
    /// `get_decision` calls.
    pub fn decisions_for_uids(
        &self,
        account_id: &str,
        folder_path: &str,
        uids: &[u32],
    ) -> Result<Vec<MailDecision>, MailError> {
        if uids.is_empty() {
            return Ok(Vec::new());
        }
        let conn = self.read_conn()?;
        let json = serde_json::to_string(uids)?;
        let sql = format!(
            "SELECT {DECISION_COLUMNS} FROM mail_decisions \
             WHERE account_id = ?1 AND folder_path = ?2 \
             AND uid IN (SELECT value FROM json_each(?3))"
        );
        let mut statement = conn.prepare(&sql)?;
        let rows =
            statement.query_map(params![account_id, folder_path, json], decision_from_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn get_decision_by_message_id(
        &self,
        message_id: &str,
    ) -> Result<Option<MailDecision>, MailError> {
        let conn = self.read_conn()?;
        let sql = format!(
            "SELECT {DECISION_COLUMNS} FROM mail_decisions \
             WHERE message_id = ?1 ORDER BY decided_at DESC LIMIT 1"
        );
        conn.query_row(&sql, params![message_id], decision_from_row)
            .optional()
            .map_err(MailError::from)
    }

    /// Retrouve le premier message local correspondant à un `Message-ID` RFC 5322
    /// (utilisé lors de l'import E2EE des décisions calculées par un autre appareil).
    pub fn find_message_by_message_id(
        &self,
        message_id: &str,
    ) -> Result<Option<(String, String, u32)>, MailError> {
        let conn = self.read_conn()?;
        conn.query_row(
            "SELECT account_id, folder_path, uid FROM messages \
             WHERE message_id = ?1 ORDER BY date DESC LIMIT 1",
            params![message_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(MailError::from)
    }

    pub fn list_decisions(
        &self,
        account_id: Option<&str>,
        folder_path: Option<&str>,
        limit: usize,
    ) -> Result<Vec<MailDecision>, MailError> {
        let conn = self.read_conn()?;
        let bounded = (limit.clamp(1, 2000)) as i64;
        let mut clauses: Vec<&str> = Vec::new();
        let mut values: Vec<Box<dyn ToSql>> = Vec::new();
        if let Some(account) = account_id.filter(|s| !s.trim().is_empty()) {
            clauses.push("account_id = ?");
            values.push(Box::new(account.to_string()));
        }
        if let Some(folder) = folder_path.filter(|s| !s.trim().is_empty()) {
            clauses.push("folder_path = ?");
            values.push(Box::new(folder.to_string()));
        }
        let where_sql = if clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {} ", clauses.join(" AND "))
        };
        values.push(Box::new(bounded));
        let sql = format!(
            "SELECT {DECISION_COLUMNS} FROM mail_decisions {where_sql}\
             ORDER BY decided_at DESC LIMIT ?"
        );
        let refs: Vec<&dyn ToSql> = values.iter().map(|v| v.as_ref()).collect();
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(refs.as_slice(), decision_from_row)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn update_suggested_folder(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
        suggested_folder: &str,
        confidence: f64,
    ) -> Result<(), MailError> {
        let conn = self.conn()?;
        conn.execute(
            "UPDATE mail_decisions SET suggested_folder = ?4, suggested_folder_conf = ?5 \
             WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
            params![account_id, folder_path, uid, suggested_folder, confidence],
        )?;
        Ok(())
    }

    pub fn delete_decision(
        &self,
        account_id: &str,
        folder_path: &str,
        uid: u32,
    ) -> Result<(), MailError> {
        let conn = self.conn()?;
        conn.execute(
            "DELETE FROM mail_decisions WHERE account_id = ?1 AND folder_path = ?2 AND uid = ?3",
            params![account_id, folder_path, uid],
        )?;
        Ok(())
    }

    pub fn clear_decisions(&self, account_id: Option<&str>) -> Result<usize, MailError> {
        let conn = self.conn()?;
        let removed = match account_id.filter(|s| !s.trim().is_empty()) {
            Some(account) => conn.execute(
                "DELETE FROM mail_decisions WHERE account_id = ?1",
                params![account],
            )?,
            None => conn.execute("DELETE FROM mail_decisions", [])?,
        };
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Address, PgpState};

    #[test]
    fn delete_messages_drops_attachments() {
        let store = Store::open_in_memory().expect("open");
        store.migrate().expect("migrate");
        store
            .upsert_account("perso", "Perso", "roman@lavande.fr")
            .expect("account");
        store
            .upsert_message(&Message {
                account_id: "perso".to_string(),
                folder_path: "INBOX".to_string(),
                uid: 1,
                uidvalidity: 7,
                thread_id: "t1".to_string(),
                message_id: Some("<m1@x>".to_string()),
                in_reply_to: None,
                references: Vec::new(),
                from: Address {
                    name: None,
                    email: "marc@mail.fr".to_string(),
                },
                to: Vec::new(),
                cc: Vec::new(),
                subject: "Planning".to_string(),
                date: None,
                flags: Flags::default(),
                size: 10,
                pgp: PgpState::None,
                pgp_detail: None,
                preview: String::new(),
                body_text: None,
                body_html: None,
                spam_score: None,
                spam_action: None,
                spam_symbols: Vec::new(),
                attachments: vec![AttachmentMeta {
                    filename: "a.png".to_string(),
                    mime: "image/png".to_string(),
                    size: 4,
                    inline: false,
                }],
            })
            .expect("insert");
        assert!(
            !attachments_of_on(&store.conn().expect("lock"), "perso", "INBOX", None)
                .expect("attachments")
                .is_empty()
        );

        assert_eq!(
            store
                .delete_messages("perso", "INBOX", &[1])
                .expect("delete"),
            1
        );
        assert!(
            attachments_of_on(&store.conn().expect("lock"), "perso", "INBOX", None)
                .expect("attachments")
                .is_empty()
        );
    }

    #[test]
    fn umbra_v15_cache_migrates_and_merges_without_inventing_hints() {
        let store = Store::open_in_memory().unwrap();
        store.migrate().unwrap();
        store.conn().unwrap().execute_batch(
            "ALTER TABLE messages DROP COLUMN forwarded_alias;
             PRAGMA user_version = 15;
             INSERT INTO messages (account_id, folder_path, uid, uidvalidity, thread_id, references_json,
                 from_json, to_json, cc_json, subject, unread, starred, answered, size, pgp, preview)
             VALUES ('a', 'INBOX', 1, 7, 't1', '[]', '{\"email\":\"shop@alias.test\"}', '[]', '[]',
                 'Shop', 1, 0, 0, 10, 'none', '');
             INSERT INTO attachments (account_id, folder_path, uid, idx, filename, mime, size, inline)
             VALUES ('a', 'INBOX', 1, 0, 'file.txt', 'text/plain', 5, 0);
             INSERT INTO contacts (account_id, email, received) VALUES ('a', 'shop@alias.test', 4);"
        ).unwrap();
        let old = store.snapshot_bytes().unwrap();
        let changes = store.conn().unwrap().total_changes();
        store.migrate().unwrap();
        store.migrate().unwrap();
        assert_eq!(
            store.conn().unwrap().total_changes(),
            changes,
            "v15 must not rewrite mailbox data"
        );
        let get = |db: &Store| db.get_message_dto("a", "INBOX", 1).unwrap().unwrap();
        assert!(get(&store).umbra.is_none());
        let parsed = crate::parse_message(b"From: shop@alias.test\r\nX-Umbra-Alias: shop@alias.test\r\nX-Umbra-Alias-Id: a1\r\n\r\nHello").unwrap();
        store.set_body("a", "INBOX", 1, 7, &parsed).unwrap();
        let current = store.snapshot_bytes().unwrap();
        for (snapshot, expected) in [(old, None), (current, Some("a1"))] {
            let dest = Store::open_in_memory().unwrap();
            dest.migrate().unwrap();
            dest.restore_from_bytes(&snapshot, false).unwrap();
            assert_eq!(
                get(&dest).umbra.as_ref().map(|hint| hint.id.as_str()),
                expected
            );
        }
    }

    #[test]
    fn store_is_send_and_sync() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<Store>();
    }

    /// A database written before `pgp_detail`, `modseq`, the per-account PGP
    /// switch and the folder delimiter: the columns `add_missing_columns` adds.
    fn legacy_database() -> Connection {
        let conn = Connection::open_in_memory().expect("open");
        conn.execute_batch(
            "CREATE TABLE accounts (id TEXT PRIMARY KEY, label TEXT, email TEXT); \
             CREATE TABLE folders (account_id TEXT, path TEXT, name TEXT, role TEXT, \
             uidvalidity INTEGER, uidnext INTEGER, last_sync_at TEXT, \
             PRIMARY KEY (account_id, path)); \
             CREATE TABLE messages (account_id TEXT, folder_path TEXT, uid INTEGER, \
             uidvalidity INTEGER, thread_id TEXT, message_id TEXT, in_reply_to TEXT, \
             references_json TEXT, from_json TEXT, to_json TEXT, cc_json TEXT, \
             subject TEXT, date TEXT, unread INTEGER, starred INTEGER, answered INTEGER, \
             size INTEGER, pgp TEXT, preview TEXT, body_text TEXT, body_html TEXT, \
             PRIMARY KEY (account_id, folder_path, uid)); \
             INSERT INTO accounts VALUES ('perso', 'Perso', 'roman@lavande.fr'); \
             INSERT INTO folders VALUES ('perso', 'INBOX', 'Boite', 'inbox', 7, 10, NULL);",
        )
        .expect("old schema");
        conn
    }

    /// A database written by the schema that predates `modseq` keeps its rows
    /// and gains the column, empty: the next sync of those folders is the full
    /// pass, which is the safe path.
    #[test]
    fn migrate_adds_modseq_to_an_older_database() {
        let conn = legacy_database();
        assert!(!column_exists(&conn, "folders", "modseq").expect("probe"));

        add_missing_columns(&conn).expect("migrate");
        assert!(column_exists(&conn, "folders", "modseq").expect("probe"));
        let folder = get_folder_on(&conn, "perso", "INBOX")
            .expect("folder")
            .expect("present");
        assert_eq!(folder.uidvalidity, 7);
        assert_eq!(folder.modseq, None);

        add_missing_columns(&conn).expect("migrate again");
    }

    /// A database written before the hierarchy delimiter keeps its folders and
    /// gains the column, empty: a folder without a tree is a flat one.
    #[test]
    fn migrate_adds_the_hierarchy_delimiter_to_an_older_database() {
        let conn = legacy_database();
        assert!(!column_exists(&conn, "folders", "delimiter").expect("probe"));

        add_missing_columns(&conn).expect("migrate");
        assert!(column_exists(&conn, "folders", "delimiter").expect("probe"));
        let folder = get_folder_on(&conn, "perso", "INBOX")
            .expect("folder")
            .expect("present");
        assert_eq!(folder.delimiter, None);

        add_missing_columns(&conn).expect("migrate again");
    }

    /// A database written before the PGP switch keeps its accounts and gains
    /// the column enabled: a migration never closes an account by surprise.
    #[test]
    fn migrate_adds_the_pgp_switch_to_an_older_database() {
        let conn = legacy_database();
        assert!(!column_exists(&conn, "accounts", "pgp").expect("probe"));

        add_missing_columns(&conn).expect("migrate");
        assert!(column_exists(&conn, "accounts", "pgp").expect("probe"));
        let pgp: i64 = conn
            .query_row("SELECT pgp FROM accounts WHERE id = 'perso'", [], |row| {
                row.get(0)
            })
            .expect("compte");
        assert_eq!(pgp, 1, "l'interrupteur est ouvert par défaut");

        add_missing_columns(&conn).expect("migrate again");
    }

    /// A database written before the free-text summary gains the column on the
    /// decisions it already holds, empty: a cached decision stays readable.
    #[test]
    fn migrate_adds_the_decision_description_to_an_older_database() {
        let conn = legacy_database();
        conn.execute_batch(
            "CREATE TABLE mail_decisions (account_id TEXT NOT NULL, folder_path TEXT NOT NULL, \
             uid INTEGER NOT NULL, message_id TEXT, content_hash TEXT NOT NULL, \
             schema_version INTEGER NOT NULL, model TEXT NOT NULL, category TEXT NOT NULL, \
             category_conf REAL NOT NULL, category_probs_json TEXT NOT NULL, urgency REAL NOT NULL, \
             needs_reply REAL NOT NULL, has_task REAL NOT NULL, has_event REAL NOT NULL, \
             security TEXT NOT NULL, security_conf REAL NOT NULL, cleanup_score REAL NOT NULL, \
             assignee TEXT, assignee_conf REAL, totp_code TEXT, totp_service TEXT, \
             suggested_folder TEXT, suggested_folder_conf REAL, decided_at INTEGER NOT NULL, \
             source TEXT NOT NULL DEFAULT 'local', \
             PRIMARY KEY (account_id, folder_path, uid)); \
             INSERT INTO mail_decisions VALUES ('perso', 'INBOX', 7, NULL, 'hash', 1, \
             'mammoth-1', 'info', 0.9, '{}', 1.0, 0.0, 0.0, 0.0, 'safe', 0.99, 0.0, NULL, NULL, \
             NULL, NULL, NULL, NULL, 1700000000, 'local');",
        )
        .expect("old decisions");
        assert!(!column_exists(&conn, "mail_decisions", "description").expect("probe"));

        add_missing_columns(&conn).expect("migrate");
        assert!(column_exists(&conn, "mail_decisions", "description").expect("probe"));
        let description: Option<String> = conn
            .query_row(
                "SELECT description FROM mail_decisions WHERE uid = 7",
                [],
                |row| row.get(0),
            )
            .expect("décision");
        assert_eq!(description, None);

        add_missing_columns(&conn).expect("migrate again");
    }

    /// A database written before the Rspamd verdict keeps its messages and
    /// gains the two columns, empty: a message never scored reads back as
    /// `spam_score: None`.
    #[test]
    fn migrate_adds_the_spam_columns_to_an_older_database() {
        let conn = legacy_database();
        conn.execute(
            "INSERT INTO messages (account_id, folder_path, uid, thread_id, references_json, \
             from_json, to_json, cc_json, subject) \
             VALUES ('perso', 'INBOX', 7, 't1', '[]', '{}', '[]', '[]', 'Planning')",
            [],
        )
        .expect("message");
        assert!(!column_exists(&conn, "messages", "spam_score").expect("probe"));
        assert!(!column_exists(&conn, "messages", "spam_action").expect("probe"));

        add_missing_columns(&conn).expect("migrate");
        assert!(column_exists(&conn, "messages", "spam_score").expect("probe"));
        assert!(column_exists(&conn, "messages", "spam_action").expect("probe"));
        let (score, action): (Option<f64>, Option<String>) = conn
            .query_row(
                "SELECT spam_score, spam_action FROM messages WHERE uid = 7",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("message");
        assert_eq!(score, None);
        assert_eq!(action, None);

        add_missing_columns(&conn).expect("migrate again");
    }

    /// The bundled SQLite must carry FTS5 (`ENABLE_FTS5`) with
    /// `contentless_delete`: the local search has no fallback.
    #[test]
    fn the_bundled_sqlite_compiles_fts5() {
        let store = Store::open_in_memory().expect("open");
        let conn = store.conn().expect("lock");
        conn.execute_batch(
            "CREATE VIRTUAL TABLE probe USING fts5(body, content='', contentless_delete=1, \
             tokenize=\"unicode61 remove_diacritics 2\"); \
             INSERT INTO probe (rowid, body) VALUES (1, 'zèbre');",
        )
        .expect("FTS5 compilé");
        let hits: i64 = conn
            .query_row(
                "SELECT count(*) FROM probe WHERE probe MATCH '\"ZEBRE\"'",
                [],
                |row| row.get(0),
            )
            .expect("requête");
        assert_eq!(hits, 1);
        conn.execute("DELETE FROM probe WHERE rowid = 1", [])
            .expect("contentless_delete");
    }

    /// A mailbox written before the index existed: `migrate` indexes what is
    /// stored, and the messages opened before the column existed keep their
    /// attachments.
    #[test]
    fn migrating_an_older_database_indexes_it_and_backfills_the_attachment_flag() {
        let conn = legacy_database();
        conn.pragma_update(None, "user_version", 6)
            .expect("version");
        conn.execute_batch(
            "CREATE TABLE attachments (account_id TEXT, folder_path TEXT, uid INTEGER, \
             idx INTEGER, filename TEXT, mime TEXT, size INTEGER, inline INTEGER, \
             PRIMARY KEY (account_id, folder_path, uid, idx)); \
             INSERT INTO messages (account_id, folder_path, uid, uidvalidity, thread_id, \
             message_id, in_reply_to, references_json, from_json, to_json, cc_json, subject, \
             date, unread, starred, answered, size, pgp, preview, body_text, body_html) \
             VALUES ('perso', 'INBOX', 1, 7, 't1', '<m1@x>', NULL, '[]', \
             '{\"name\":\"Léa\",\"email\":\"lea@mail.fr\"}', '[]', '[]', 'Zèbre rayé', \
             '2026-01-02T10:00:00Z', 1, 0, 0, 10, 'none', '', 'corps xylophone', NULL); \
             INSERT INTO attachments VALUES ('perso', 'INBOX', 1, 0, 'a.pdf', \
             'application/pdf', 4, 0);",
        )
        .expect("base ancienne");
        let store = Store::from_connection(conn).expect("store");
        store.migrate().expect("migrate");

        assert!(
            column_exists(&store.conn().expect("lock"), "messages", "has_attachment")
                .expect("probe")
        );
        assert_eq!(
            store
                .search_messages("perso", "zebre", 10)
                .expect("sujet")
                .len(),
            1
        );
        assert_eq!(
            store
                .search_messages("perso", "xylophone", 10)
                .expect("corps")
                .len(),
            1
        );
        assert_eq!(
            store
                .search_messages("perso", "lea@mail", 10)
                .expect("expéditeur")
                .len(),
            1
        );
        let attached = store
            .search(
                "perso",
                &SearchFilter {
                    has_attachment: Some(true),
                    limit: 10,
                    ..SearchFilter::default()
                },
            )
            .expect("pièces jointes");
        assert_eq!(attached.len(), 1);
        store.migrate().expect("migrate again");
        assert_eq!(
            store
                .search_messages("perso", "zebre", 10)
                .expect("sujet")
                .len(),
            1
        );
    }

    /// The backfill walks a mailbox bigger than one batch without stopping on
    /// the way.
    #[test]
    fn the_backfill_walks_a_mailbox_batch_after_batch() {
        let conn = legacy_database();
        conn.pragma_update(None, "user_version", 6)
            .expect("version");
        conn.execute_batch(
            "WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5001) \
             INSERT INTO messages (account_id, folder_path, uid, uidvalidity, thread_id, \
             message_id, in_reply_to, references_json, from_json, to_json, cc_json, subject, \
             date, unread, starred, answered, size, pgp, preview, body_text, body_html) \
             SELECT 'perso', 'INBOX', i, 7, 't' || i, NULL, NULL, '[]', \
             '{\"name\":null,\"email\":\"marc@mail.fr\"}', '[]', '[]', 'corps ' || i, \
             '2026-01-02T10:00:00Z', 0, 0, 0, 10, 'none', '', 'xylophone ' || i, NULL FROM n;",
        )
        .expect("grosse boîte");
        let store = Store::from_connection(conn).expect("store");
        store.migrate().expect("migrate");

        assert_eq!(
            store
                .search_messages("perso", "xylophone", -1)
                .expect("corps")
                .len(),
            5001
        );
    }

    #[test]
    fn mail_decisions_upsert_lookup_and_clear() {
        let store = Store::open_in_memory().expect("open");
        store.migrate().expect("migrate");
        let mut probs = HashMap::new();
        probs.insert("auth_totp".to_string(), 0.96);
        probs.insert("info".to_string(), 0.04);

        let decision = MailDecision {
            account_id: "perso".into(),
            folder_path: "INBOX".into(),
            uid: 42,
            message_id: Some("<otp-42@github.com>".into()),
            content_hash: "abc12345".into(),
            schema_version: 1,
            model: "mammoth-1".into(),
            description: Some("Code de vérification GitHub, expire dans 10 minutes.".into()),
            category: "auth_totp".into(),
            category_conf: 0.96,
            category_probs: probs,
            urgency: 2.1,
            needs_reply: 0.02,
            has_task: 0.01,
            has_event: 0.0,
            security: "safe".into(),
            security_conf: 0.99,
            cleanup_score: 0.91,
            assignee: None,
            assignee_conf: None,
            totp_code: Some("482917".into()),
            totp_service: Some("GitHub".into()),
            suggested_folder: None,
            suggested_folder_conf: None,
            decided_at: 1_700_000_000,
            source: "local".into(),
        };

        store.upsert_decision(&decision).expect("upsert");
        let fetched = store
            .get_decision("perso", "INBOX", 42)
            .expect("get")
            .expect("present");
        assert_eq!(fetched.totp_code.as_deref(), Some("482917"));
        assert_eq!(fetched.category, "auth_totp");
        assert_eq!(
            fetched.description.as_deref(),
            Some("Code de vérification GitHub, expire dans 10 minutes.")
        );

        let mut cleared = fetched.clone();
        cleared.description = None;
        store.upsert_decision(&cleared).expect("re-upsert");
        let kept = store
            .get_decision("perso", "INBOX", 42)
            .expect("get")
            .expect("present");
        assert_eq!(
            kept.description.as_deref(),
            Some("Code de vérification GitHub, expire dans 10 minutes."),
            "une description existante survit à un nouveau triage sans description"
        );

        let by_mid = store
            .get_decision_by_message_id("<otp-42@github.com>")
            .expect("mid")
            .expect("present");
        assert_eq!(by_mid.uid, 42);

        store
            .update_suggested_folder("perso", "INBOX", 42, "Auth", 0.92)
            .expect("folder");
        let updated = store
            .get_decision("perso", "INBOX", 42)
            .expect("get")
            .expect("present");
        assert_eq!(updated.suggested_folder.as_deref(), Some("Auth"));

        assert_eq!(
            store
                .list_decisions(Some("perso"), None, 50)
                .expect("list")
                .len(),
            1
        );
        assert_eq!(store.clear_decisions(Some("perso")).expect("clear"), 1);
        assert!(store
            .get_decision("perso", "INBOX", 42)
            .expect("empty")
            .is_none());
    }

    #[test]
    fn relink_replies_uses_indexed_message_references_without_table_scan() {
        let store = Store::open_in_memory().expect("open");
        store.migrate().expect("migrate");

        let conn = store.conn().expect("conn");
        let plan: Vec<String> = conn
            .prepare(
                "EXPLAIN QUERY PLAN \
                 UPDATE messages SET thread_id = ?3 \
                 WHERE (account_id, folder_path, uid) IN (\
                     SELECT account_id, folder_path, uid FROM message_references \
                     WHERE account_id = ?1 AND ref_message_id = ?2) \
                 AND thread_id IS NOT ?3",
            )
            .expect("prepare")
            .query_map(params!["perso", "<root@ex>", "thread-root"], |row| {
                row.get::<_, String>(3)
            })
            .expect("query")
            .collect::<Result<_, _>>()
            .expect("rows");
        let joined = plan.join(" | ");
        assert!(
            joined.contains("message_references"),
            "query plan should use message_references index, got: {joined}"
        );
        assert!(
            !joined.contains("SCAN messages"),
            "query plan must not full-scan messages, got: {joined}"
        );
    }

    #[test]
    fn migration_v14_backfills_message_references_and_relinks_replies() {
        let store = Store::open_in_memory().expect("open");
        store.migrate().expect("migrate");
        {
            let conn = store.conn().expect("conn");
            conn.execute(
                "INSERT INTO messages (account_id, folder_path, uid, uidvalidity, thread_id, \
                 message_id, in_reply_to, references_json, from_json, to_json, cc_json, subject, \
                 date, unread, starred, answered, size, pgp, preview) \
                 VALUES ('perso', 'INBOX', 10, 1, 'old-thread', '<child@ex>', NULL, \
                 '[\"<root@ex>\",\"<mid@ex>\"]', '{\"name\":null,\"email\":\"a@ex\"}', '[]', '[]', 'Re: Test', \
                 '2026-01-01T00:00:00Z', 1, 0, 0, 100, 'none', '')",
                [],
            )
            .expect("seed message");
            conn.execute("DELETE FROM message_references", [])
                .expect("clear refs");
            conn.pragma_update(None, "user_version", 13)
                .expect("set v13");
        }

        store.migrate().expect("migrate to v14");
        let updated = store
            .relink_replies("perso", "<root@ex>", "root-thread")
            .expect("relink");
        assert_eq!(updated, 1);
        let msg = store
            .get_message("perso", "INBOX", 10)
            .expect("get")
            .expect("present");
        assert_eq!(msg.thread_id, "root-thread");
    }

    #[test]
    fn file_store_reads_concurrently_while_write_lock_is_held() {
        let path = std::env::temp_dir().join(format!(
            "lavande-store-wal-test-{}-{}.db",
            std::process::id(),
            rand::random::<u64>()
        ));
        let store = Store::open(&path).expect("open file");
        store.migrate().expect("migrate");
        store
            .upsert_account("perso", "Perso", "me@example.com")
            .expect("account");

        // Hold the write mutex and verify reads on `read_conn` do not deadlock.
        let _write_guard = store.conn().expect("write lock");
        let accounts = store.list_accounts().expect("concurrent read");
        assert_eq!(accounts.len(), 1);
        drop(_write_guard);
        drop(store);

        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("db-wal"));
        let _ = std::fs::remove_file(path.with_extension("db-shm"));
    }
}
