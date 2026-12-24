//! Shared state: the SQLite store, the accounts file, the secrets and the
//! daemon token.

use std::fs;
use std::path::{Path, PathBuf};

use axum::http::StatusCode;
use lavande_mail::config::{AccountConfig, AuthConfig};
use lavande_mail::model::Folder;
use lavande_mail::pgp::PgpKeyring;
use lavande_mail::store::Store;
use lavande_mail::tls::TlsOptions;

use crate::calendar_sources::{self, CalendarSource};
use crate::config_file::{self, StoredAccount};
use crate::copilot::{self, CopilotTokens};
use crate::decision::{self, DecisionConfig};
use crate::discovery::{Discovery, DiscoveryEndpoints};
use crate::error::ApiError;
use crate::events::{Event, Events};
use crate::llm;
use crate::oauth_flow::Sessions;
use crate::pgp_keys::PgpStore;
use crate::secrets::{AccountSecrets, SecretBackend, Secrets};
use crate::sync_secrets;
use crate::token;

pub const ACCOUNTS_FILE: &str = "accounts.json";
pub const DATABASE_FILE: &str = "mail.db";
pub const BACKUP_CONFIG_FILE: &str = "backup.json";
pub const CLIENT_SNAPSHOT_FILE: &str = "backup-client-snapshot.json";
pub const BACKUP_SECRET_ID: &str = "backup:passphrase";

type FileStamp = (std::time::SystemTime, u64);
type AccountsCache = Option<(Option<FileStamp>, Vec<StoredAccount>)>;

pub struct AppState {
    data_dir: PathBuf,
    store: Store,
    accounts_path: PathBuf,
    calendars_path: PathBuf,
    decision_path: PathBuf,
    pub(crate) spam_policy: crate::extensions::SpamPolicy,
    pub(crate) rspamd_gate: tokio::sync::RwLock<()>,
    llm_path: PathBuf,
    backup_path: PathBuf,
    client_snapshot_path: PathBuf,
    secrets: Secrets,
    token: String,
    tls: TlsOptions,
    discovery: Discovery,
    sessions: Sessions,
    copilot: copilot::Settings,
    copilot_sessions: copilot::Sessions,
    events: Events,
    pgp: PgpStore,
    public_url: String,
    accounts_cache: std::sync::RwLock<AccountsCache>,
    accounts_lock: tokio::sync::Mutex<()>,
    private_calendar_fetch: std::sync::atomic::AtomicBool,
}

impl AppState {
    /// Opens and migrates the store of `data_dir`. `accounts.json` is read on
    /// demand: the file is the source of truth for the accounts. Secrets live
    /// outside it (keychain or encrypted file) and legacy inline secrets are
    /// migrated on open.
    pub async fn open(data_dir: impl AsRef<Path>, tls: TlsOptions) -> Result<Self, ApiError> {
        Self::open_with(
            data_dir,
            tls,
            DiscoveryEndpoints::default(),
            SecretBackend::from_env()?,
        )
        .await
    }

    pub async fn open_with(
        data_dir: impl AsRef<Path>,
        tls: TlsOptions,
        endpoints: DiscoveryEndpoints,
        backend: SecretBackend,
    ) -> Result<Self, ApiError> {
        let data_dir = data_dir.as_ref();
        fs::create_dir_all(data_dir)?;
        let store = Store::open(data_dir.join(DATABASE_FILE))?;
        store.migrate()?;
        let secrets = Secrets::open(backend, data_dir).await?;
        let pgp = PgpStore::open(data_dir, secrets.clone());
        let token = token::load_or_create(data_dir)?;
        let state = Self {
            data_dir: data_dir.to_path_buf(),
            store,
            accounts_path: data_dir.join(ACCOUNTS_FILE),
            calendars_path: data_dir.join(calendar_sources::SOURCES_FILE),
            decision_path: data_dir.join(decision::CONFIG_FILE),
            spam_policy: Default::default(),
            rspamd_gate: Default::default(),
            llm_path: data_dir.join(llm::CONFIG_FILE),
            backup_path: data_dir.join(BACKUP_CONFIG_FILE),
            client_snapshot_path: data_dir.join(CLIENT_SNAPSHOT_FILE),
            secrets,
            token,
            tls,
            discovery: Discovery::new(endpoints)?,
            sessions: Sessions::default(),
            copilot: copilot::Settings::default(),
            copilot_sessions: copilot::Sessions::default(),
            events: Events::default(),
            pgp,
            public_url: env_url(),
            accounts_cache: std::sync::RwLock::new(None),
            accounts_lock: tokio::sync::Mutex::new(()),
            private_calendar_fetch: std::sync::atomic::AtomicBool::new(false),
        };
        state.migrate_inline_secrets().await?;
        Ok(state)
    }

    /// Legacy `accounts.json` carried passwords and refresh tokens inline:
    /// move them to the secret store once, then rewrite the file stripped.
    async fn migrate_inline_secrets(&self) -> Result<(), ApiError> {
        let mut accounts = config_file::load(&self.accounts_path)?;
        let migrated = self.extract_secrets(&mut accounts).await?;
        if migrated > 0 {
            config_file::save(&self.accounts_path, &accounts)?;
            tracing::info!(
                accounts = migrated,
                "secrets déplacés hors de accounts.json"
            );
        }
        Ok(())
    }

    /// Moves any inline secret to the secret store; returns how many moved.
    async fn extract_secrets(&self, accounts: &mut [StoredAccount]) -> Result<usize, ApiError> {
        let mut moved = 0;
        for account in accounts.iter_mut() {
            if let Some(secrets) = account.take_secrets() {
                self.secrets.put(&account.id, &secrets).await?;
                moved += 1;
            }
        }
        Ok(moved)
    }

    pub fn discovery(&self) -> &Discovery {
        &self.discovery
    }

    pub fn sessions(&self) -> &Sessions {
        &self.sessions
    }

    pub fn copilot(&self) -> &copilot::Settings {
        &self.copilot
    }

    pub fn set_copilot(&mut self, settings: copilot::Settings) {
        self.copilot = settings;
    }

    #[doc(hidden)]
    pub fn set_accounts_path(&mut self, path: PathBuf) {
        self.accounts_path = path;
    }

    pub fn copilot_sessions(&self) -> &copilot::Sessions {
        &self.copilot_sessions
    }

    pub fn events(&self) -> &Events {
        &self.events
    }

    /// Base publique du démon, utilisée comme `redirect_uri` OAuth2.
    pub fn public_url(&self) -> &str {
        &self.public_url
    }

    pub fn tls(&self) -> &TlsOptions {
        &self.tls
    }

    pub fn store(&self) -> &Store {
        &self.store
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn secrets(&self) -> &Secrets {
        &self.secrets
    }

    pub fn pgp(&self) -> &PgpStore {
        &self.pgp
    }

    /// Autorise le téléchargement d'un calendrier depuis une adresse locale ou
    /// privée : réservé aux tests, jamais activé par défaut.
    #[doc(hidden)]
    pub fn allow_private_calendar_fetch(&self) {
        self.private_calendar_fetch
            .store(true, std::sync::atomic::Ordering::Relaxed);
    }

    pub fn calendar_fetch_allows_private(&self) -> bool {
        self.private_calendar_fetch
            .load(std::sync::atomic::Ordering::Relaxed)
    }

    fn accounts_file_stamp(&self) -> Option<(std::time::SystemTime, u64)> {
        let meta = fs::metadata(&self.accounts_path).ok()?;
        let modified = meta.modified().ok()?;
        Some((modified, meta.len()))
    }

    /// Accounts without their secrets: listing, duplicate and existence checks.
    /// Cached in memory and validated against `accounts.json` mtime + size so
    /// hot API requests avoid re-reading and parsing JSON on every call.
    pub fn stored_accounts(&self) -> Result<Vec<StoredAccount>, ApiError> {
        let stamp = self.accounts_file_stamp();
        if let Ok(guard) = self.accounts_cache.read() {
            if let Some((cached_stamp, cached)) = guard.as_ref() {
                if *cached_stamp == stamp {
                    return Ok(cached.clone());
                }
            }
        }
        let loaded = config_file::load(&self.accounts_path)?;
        if let Ok(mut guard) = self.accounts_cache.write() {
            *guard = Some((stamp, loaded.clone()));
        }
        Ok(loaded)
    }

    pub fn ensure_account(&self, id: &str) -> Result<(), ApiError> {
        let stamp = self.accounts_file_stamp();
        if let Ok(guard) = self.accounts_cache.read() {
            if let Some((cached_stamp, cached)) = guard.as_ref() {
                if *cached_stamp == stamp {
                    return if cached.iter().any(|account| account.id == id) {
                        Ok(())
                    } else {
                        Err(ApiError::not_found(format!("compte « {id} » inconnu")))
                    };
                }
            }
        }
        if self
            .stored_accounts()?
            .iter()
            .any(|account| account.id == id)
        {
            Ok(())
        } else {
            Err(ApiError::not_found(format!("compte « {id} » inconnu")))
        }
    }

    /// One account as `accounts.json` holds it, still without its secrets.
    pub fn stored_account(&self, id: &str) -> Result<StoredAccount, ApiError> {
        self.stored_accounts()?
            .into_iter()
            .find(|account| account.id == id)
            .ok_or_else(|| ApiError::not_found(format!("compte « {id} » inconnu")))
    }

    /// Sets the PGP switch of one account. The identity row of the store is
    /// written first: an account known to `accounts.json` but never synced has
    /// no SQLite row yet, and its switch must still be storable.
    pub fn set_pgp_enabled(&self, account: &StoredAccount, enabled: bool) -> Result<(), ApiError> {
        self.store
            .upsert_account(&account.id, &account.label, &account.email)?;
        self.store.set_pgp_enabled(&account.id, enabled)?;
        Ok(())
    }

    /// The keyring one account may decrypt with: the whole one when its PGP
    /// switch is on, an empty one otherwise, so encrypted bodies stay closed.
    pub async fn keyring_for(&self, account_id: &str) -> Result<PgpKeyring, ApiError> {
        if self.store.pgp_enabled(account_id)? {
            self.pgp.keyring().await
        } else {
            Ok(PgpKeyring::new())
        }
    }

    pub async fn accounts(&self) -> Result<Vec<AccountConfig>, ApiError> {
        let stored = self.stored_accounts()?;
        let mut configs = Vec::with_capacity(stored.len());
        for account in stored {
            let secrets = self.secrets.get(&account.id).await?;
            if account.needs_reauth && secrets.is_none() {
                continue;
            }
            configs.push(account.into_config(secrets)?);
        }
        Ok(configs)
    }

    pub async fn account(&self, id: &str) -> Result<AccountConfig, ApiError> {
        let stored = self.stored_account(id)?;
        let secrets = self.secrets.get(id).await?;
        stored.into_config(secrets)
    }

    /// Updates the label of one account only: the email, the endpoints and the
    /// secrets stay untouched.
    pub async fn rename_account(&self, id: &str, label: &str) -> Result<StoredAccount, ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let mut accounts = self.stored_accounts()?;
        let account = accounts
            .iter_mut()
            .find(|account| account.id == id)
            .ok_or_else(|| ApiError::not_found(format!("compte « {id} » inconnu")))?;
        account.label = label.to_string();
        let renamed = account.clone();
        self.save_accounts(&mut accounts).await?;
        self.store.upsert_account(id, label, &renamed.email)?;
        Ok(renamed)
    }

    /// Which folders an account syncs. `None` means the default selection
    /// (every discovered folder).
    pub fn sync_folders(&self, id: &str) -> Result<Option<Vec<String>>, ApiError> {
        Ok(self.stored_account(id)?.synced_folders)
    }

    /// Which folders feed the AI analysis of an account. `None` means the
    /// default selection (the reception: INBOX and personal folders).
    pub fn ai_folders(&self, id: &str) -> Result<Option<Vec<String>>, ApiError> {
        Ok(self.stored_account(id)?.ai_folders)
    }

    pub async fn add_account(
        &self,
        config: &AccountConfig,
        folders: &[Folder],
    ) -> Result<(), ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let mut accounts = self.stored_accounts()?;
        if accounts.iter().any(|known| known.id == config.id) {
            return Err(ApiError::conflict(
                "config",
                format!(
                    "le compte « {} » est déjà connecté sur cet appareil",
                    config.id
                ),
            ));
        }
        let mut stored = StoredAccount::from_config(config);
        if let Some(secrets) = stored.take_secrets() {
            self.secrets.put(&config.id, &secrets).await?;
        }
        let indexed = (|| -> Result<(), ApiError> {
            self.store
                .upsert_account(&config.id, &config.label, &config.email)?;
            for folder in folders {
                self.store.upsert_folder(folder)?;
            }
            Ok(())
        })();
        if let Err(error) = indexed {
            let _ = self.secrets.delete(&config.id).await;
            let _ = self.store.delete_account(&config.id);
            return Err(error);
        }
        accounts.push(stored);
        if let Err(error) = self.save_accounts(&mut accounts).await {
            let _ = self.secrets.delete(&config.id).await;
            let _ = self.store.delete_account(&config.id);
            return Err(error);
        }
        Ok(())
    }

    /// Records that the provider revoked the account's authorization, and tells
    /// the front on the transition only: the IDLE watcher fails on every retry,
    /// so publishing per failure would flood the stream with the same news.
    /// The flag is persisted because the daemon may restart before the user
    /// reads it.
    pub async fn mark_reauth_required(&self, id: &str) -> Result<(), ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let mut accounts = self.stored_accounts()?;
        let account = accounts
            .iter_mut()
            .find(|account| account.id == id)
            .ok_or_else(|| ApiError::not_found(format!("compte « {id} » inconnu")))?;
        if account.needs_reauth {
            return Ok(());
        }
        account.needs_reauth = true;
        self.save_accounts(&mut accounts).await?;
        tracing::info!(
            account = %id,
            "authentification refusée : reconnexion ou nouveau mot de passe requis"
        );
        self.events.publish(Event {
            kind: "account-reauth",
            account_id: id.to_string(),
            folder_path: String::new(),
            report: None,
            new_mails: Vec::new(),
        });
        Ok(())
    }

    /// Clears the flag once a connection went through, without an event: the
    /// front reads it back from the next account listing.
    pub async fn clear_reauth(&self, id: &str) -> Result<(), ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let mut accounts = self.stored_accounts()?;
        let Some(account) = accounts.iter_mut().find(|account| account.id == id) else {
            return Ok(());
        };
        if !account.needs_reauth {
            return Ok(());
        }
        account.needs_reauth = false;
        self.save_accounts(&mut accounts).await
    }

    /// Puts the secrets a fresh consent produced into an existing account. The
    /// store rows are left untouched on purpose: the history is already indexed
    /// and reimporting it would duplicate folders and messages.
    pub async fn complete_reauth(&self, config: &AccountConfig) -> Result<(), ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let mut accounts = self.stored_accounts()?;
        let Some(account) = accounts.iter_mut().find(|account| account.id == config.id) else {
            return Err(ApiError::not_found(format!(
                "compte « {} » inconnu",
                config.id
            )));
        };
        let mut stored = StoredAccount::from_config(config);
        let secrets = stored.take_secrets().ok_or_else(|| {
            ApiError::internal(
                "config",
                format!(
                    "secret du compte « {} » absent de la configuration",
                    config.id
                ),
            )
        })?;
        let previous = self.secrets.get(&config.id).await?;
        self.secrets.put(&config.id, &secrets).await?;
        account.auth = stored.auth;
        account.needs_reauth = false;
        if let Err(error) = self.save_accounts(&mut accounts).await {
            self.restore_secret(&config.id, previous).await;
            return Err(error);
        }
        Ok(())
    }

    /// Remplace le mot de passe d'un compte existant dans le coffre sans
    /// toucher à l'historique SQLite ni aux réglages de dossiers, et lève le
    /// drapeau `needs_reauth`.
    pub async fn update_account_password(
        &self,
        id: &str,
        password: &str,
        username: Option<&str>,
    ) -> Result<StoredAccount, ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let mut accounts = self.stored_accounts()?;
        let account = accounts
            .iter_mut()
            .find(|account| account.id == id)
            .ok_or_else(|| ApiError::not_found(format!("compte « {id} » inconnu")))?;
        if !matches!(
            account.auth,
            crate::config_file::StoredAuth::Password { .. }
        ) {
            return Err(ApiError::bad_request(
                "config",
                "ce compte utilise OAuth2 : utilise la reconnexion plutôt qu'un mot de passe",
            ));
        }
        let secrets = AccountSecrets::Password {
            password: password.to_string(),
        };
        let previous = self.secrets.get(id).await?;
        self.secrets.put(id, &secrets).await?;
        if let Some(next_user) = username.map(str::trim).filter(|value| !value.is_empty()) {
            account.username = next_user.to_string();
        }
        account.needs_reauth = false;
        let updated = account.clone();
        if let Err(error) = self.save_accounts(&mut accounts).await {
            self.restore_secret(id, previous).await;
            return Err(error);
        }
        Ok(updated)
    }

    /// Records the folder selection of one account only: the label, the
    /// endpoints and the secrets stay untouched.
    pub async fn update_sync_folders(
        &self,
        id: &str,
        folders: Option<Vec<String>>,
    ) -> Result<StoredAccount, ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let mut accounts = self.stored_accounts()?;
        let account = accounts
            .iter_mut()
            .find(|account| account.id == id)
            .ok_or_else(|| ApiError::not_found(format!("compte « {id} » inconnu")))?;
        account.synced_folders = folders;
        let updated = account.clone();
        self.save_accounts(&mut accounts).await?;
        Ok(updated)
    }

    /// Records the folders feeding the AI analysis of one account only: the
    /// label, the endpoints, the secrets and the sync selection stay untouched.
    pub async fn update_ai_folders(
        &self,
        id: &str,
        folders: Option<Vec<String>>,
    ) -> Result<StoredAccount, ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let mut accounts = self.stored_accounts()?;
        let account = accounts
            .iter_mut()
            .find(|account| account.id == id)
            .ok_or_else(|| ApiError::not_found(format!("compte « {id} » inconnu")))?;
        account.ai_folders = folders;
        let updated = account.clone();
        self.save_accounts(&mut accounts).await?;
        Ok(updated)
    }

    /// `true` when the account was listed in `accounts.json`.
    pub async fn remove_account(&self, id: &str) -> Result<bool, ApiError> {
        let _guard = self.accounts_lock.lock().await;
        let accounts = self.stored_accounts()?;
        if !accounts.iter().any(|account| account.id == id) {
            return Ok(false);
        }
        let mut kept: Vec<StoredAccount> = accounts
            .into_iter()
            .filter(|account| account.id != id)
            .collect();
        let previous = self.secrets.get(id).await?;
        self.secrets.delete(id).await?;
        if let Err(error) = self.save_accounts(&mut kept).await {
            self.restore_secret(id, previous).await;
            return Err(error);
        }
        Ok(true)
    }

    async fn restore_secret(&self, id: &str, previous: Option<AccountSecrets>) {
        match previous {
            Some(secret) => {
                let _ = self.secrets.put(id, &secret).await;
            }
            None => {
                let _ = self.secrets.delete(id).await;
            }
        }
    }

    pub(crate) async fn save_accounts(
        &self,
        accounts: &mut [StoredAccount],
    ) -> Result<(), ApiError> {
        let outcome = match self.extract_secrets(accounts).await {
            Ok(_) => config_file::save(&self.accounts_path, accounts),
            Err(error) => Err(error),
        };
        match outcome {
            Ok(()) => {
                let stamp = self.accounts_file_stamp();
                if let Ok(mut guard) = self.accounts_cache.write() {
                    *guard = Some((stamp, accounts.to_vec()));
                }
                Ok(())
            }
            Err(error) => {
                if let Ok(mut guard) = self.accounts_cache.write() {
                    *guard = None;
                }
                Err(error)
            }
        }
    }

    /// CalDAV sources without their credentials: listing and existence checks.
    pub fn calendar_sources(&self) -> Result<Vec<CalendarSource>, ApiError> {
        calendar_sources::load(&self.calendars_path)
    }

    pub fn calendar_source(&self, id: &str) -> Result<CalendarSource, ApiError> {
        self.calendar_sources()?
            .into_iter()
            .find(|source| source.id == id)
            .ok_or_else(|| ApiError::not_found(format!("source CalDAV « {id} » inconnue")))
    }

    /// Stores the credentials first, then the source: a source whose secrets
    /// could not be written is dropped again. The identifier is derived from
    /// the name and made unique against the sources already stored.
    pub async fn add_calendar_source(
        &self,
        name: &str,
        url: &str,
        calendar_href: Option<String>,
        credentials: AccountSecrets,
    ) -> Result<CalendarSource, ApiError> {
        let mut sources = self.calendar_sources()?;
        let source = CalendarSource {
            id: calendar_sources::unique_id(name, &sources),
            name: name.to_string(),
            url: url.to_string(),
            calendar_href,
            account_id: None,
        };
        let secret_id = calendar_sources::secret_id(&source.id);
        self.secrets.put(&secret_id, &credentials).await?;
        sources.push(source.clone());
        if let Err(error) = calendar_sources::save(&self.calendars_path, &sources) {
            let _ = self.secrets.delete(&secret_id).await;
            return Err(error);
        }
        Ok(source)
    }

    /// Source whose credentials are those of a mail account: nothing is written
    /// to the secret store, so removing the source has nothing to delete.
    pub fn add_account_calendar_source(
        &self,
        name: &str,
        url: &str,
        calendar_href: Option<String>,
        account_id: &str,
    ) -> Result<CalendarSource, ApiError> {
        let mut sources = self.calendar_sources()?;
        let source = CalendarSource {
            id: calendar_sources::unique_id(name, &sources),
            name: name.to_string(),
            url: url.to_string(),
            calendar_href,
            account_id: Some(account_id.to_string()),
        };
        sources.push(source.clone());
        calendar_sources::save(&self.calendars_path, &sources)?;
        Ok(source)
    }

    /// Narrows a stored source to one collection, or widens it back to every
    /// discovered calendar when `href` is `None`. The file is written whole, as
    /// for every other change.
    pub fn set_calendar_href(
        &self,
        id: &str,
        href: Option<String>,
    ) -> Result<CalendarSource, ApiError> {
        let mut sources = self.calendar_sources()?;
        let source = sources
            .iter_mut()
            .find(|source| source.id == id)
            .ok_or_else(|| ApiError::not_found(format!("source CalDAV « {id} » inconnue")))?;
        source.calendar_href = href;
        let updated = source.clone();
        calendar_sources::save(&self.calendars_path, &sources)?;
        Ok(updated)
    }

    /// `true` when the source was listed in `calendars.json`.
    pub async fn remove_calendar_source(&self, id: &str) -> Result<bool, ApiError> {
        let sources = self.calendar_sources()?;
        if !sources.iter().any(|source| source.id == id) {
            return Ok(false);
        }
        let kept: Vec<CalendarSource> = sources
            .into_iter()
            .filter(|source| source.id != id)
            .collect();
        calendar_sources::save(&self.calendars_path, &kept)?;
        self.secrets
            .delete(&calendar_sources::secret_id(id))
            .await?;
        Ok(true)
    }

    /// Credentials of one stored source. A source without a usable secret is
    /// an error, never an anonymous request. A source tied to a mail account
    /// borrows the credentials of that account: the password follows the
    /// account instead of being copied here.
    pub async fn calendar_credentials(&self, id: &str) -> Result<(String, String), ApiError> {
        if let Some(account_id) = self.calendar_source(id)?.account_id {
            return self.account_caldav_credentials(&account_id).await;
        }
        match self
            .secrets
            .get(&calendar_sources::secret_id(id))
            .await?
        {
            Some(AccountSecrets::Caldav { username, password }) => Ok((username, password)),
            Some(_) => Err(ApiError::internal(
                "caldav",
                format!("identifiants de la source « {id} » incompatibles avec CalDAV"),
            )),
            None => Err(ApiError::internal(
                "caldav",
                format!(
                    "identifiants de la source « {id} » absents du coffre : supprimez la source et rajoutez-la"
                ),
            )),
        }
    }

    /// Identifiants CalDAV du compte mail lié : son nom d'utilisateur et son
    /// mot de passe, jamais un secret recopié dans le coffre de la source.
    async fn account_caldav_credentials(
        &self,
        account_id: &str,
    ) -> Result<(String, String), ApiError> {
        let account = match self.account(account_id).await {
            Ok(account) => account,
            Err(error) if error.status() == StatusCode::NOT_FOUND => {
                return Err(ApiError::not_found(format!(
                    "le compte mail lié « {account_id} » n'existe plus"
                )))
            }
            Err(error) => return Err(error),
        };
        match account.auth {
            AuthConfig::Password { password } => {
                let username = account.username.trim();
                let username = if username.is_empty() {
                    account.email.trim().to_string()
                } else {
                    username.to_string()
                };
                Ok((username, password))
            }
            AuthConfig::OAuth2 { .. } => Err(ApiError::bad_request(
                "caldav",
                "ce compte utilise OAuth ; ajoutez son agenda via Google",
            )),
        }
    }

    /// Clé privée de l'appareil de synchronisation, `None` tant que le front ne
    /// l'a pas déposée (appareil neuf ou migration pas encore faite).
    pub async fn sync_device_key(&self) -> Result<Option<String>, ApiError> {
        match self.secrets.get(sync_secrets::DEVICE_SECRET_ID).await? {
            Some(AccountSecrets::SyncDevice { private_key }) => Ok(Some(private_key)),
            Some(_) => Err(ApiError::internal(
                "sync",
                "secret d'appareil incompatible : clé privée attendue",
            )),
            None => Ok(None),
        }
    }

    pub async fn set_sync_device_key(&self, private_key: &str) -> Result<(), ApiError> {
        self.secrets
            .put(
                sync_secrets::DEVICE_SECRET_ID,
                &AccountSecrets::SyncDevice {
                    private_key: private_key.to_string(),
                },
            )
            .await
    }

    pub async fn sync_account_token(&self, account_id: &str) -> Result<Option<String>, ApiError> {
        match self
            .secrets
            .get(&sync_secrets::account_secret_id(account_id))
            .await?
        {
            Some(AccountSecrets::SyncAccount { token }) => Ok(Some(token)),
            Some(_) => Err(ApiError::internal(
                "sync",
                format!("secret du compte « {account_id} » incompatible : jeton attendu"),
            )),
            None => Ok(None),
        }
    }

    pub async fn set_sync_account_token(
        &self,
        account_id: &str,
        token: &str,
    ) -> Result<(), ApiError> {
        self.secrets
            .put(
                &sync_secrets::account_secret_id(account_id),
                &AccountSecrets::SyncAccount {
                    token: token.to_string(),
                },
            )
            .await
    }

    pub async fn remove_sync_account_token(&self, account_id: &str) -> Result<(), ApiError> {
        self.secrets
            .delete(&sync_secrets::account_secret_id(account_id))
            .await
    }

    /// Jetons GitHub Copilot de l'agent IA, `None` tant que le compte GitHub
    /// n'est pas connecté.
    pub async fn copilot_tokens(&self) -> Result<Option<CopilotTokens>, ApiError> {
        match self.secrets.get(copilot::SECRET_ID).await? {
            Some(AccountSecrets::LlmCopilot {
                github_token,
                copilot_token,
                expires_at,
                login,
            }) => Ok(Some(CopilotTokens {
                github_token,
                copilot_token,
                expires_at,
                login,
            })),
            Some(_) => Err(ApiError::internal(
                "copilot",
                "secret Copilot incompatible : jeton GitHub attendu",
            )),
            None => Ok(None),
        }
    }

    pub async fn set_copilot_tokens(&self, tokens: &CopilotTokens) -> Result<(), ApiError> {
        self.secrets
            .put(
                copilot::SECRET_ID,
                &AccountSecrets::LlmCopilot {
                    github_token: tokens.github_token.clone(),
                    copilot_token: tokens.copilot_token.clone(),
                    expires_at: tokens.expires_at,
                    login: tokens.login.clone(),
                },
            )
            .await
    }

    pub async fn remove_copilot_tokens(&self) -> Result<(), ApiError> {
        self.secrets.delete(copilot::SECRET_ID).await
    }

    pub fn decision_config(&self) -> Result<DecisionConfig, ApiError> {
        let mut config = decision::load_config(&self.decision_path)?;
        self.spam_policy.apply(self, &mut config);
        Ok(config)
    }

    pub fn save_decision_config(&self, config: &DecisionConfig) -> Result<(), ApiError> {
        decision::save_config(&self.decision_path, config)
    }

    pub fn llm_path(&self) -> &Path {
        &self.llm_path
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    pub fn backup_path(&self) -> &Path {
        &self.backup_path
    }

    pub fn client_snapshot_path(&self) -> &Path {
        &self.client_snapshot_path
    }

    pub fn calendars_path(&self) -> &Path {
        &self.calendars_path
    }

    pub fn accounts_path(&self) -> &Path {
        &self.accounts_path
    }

    /// Verrouille les mutations de comptes pour un read-modify-write fait hors de ce module.
    pub(crate) async fn lock_accounts(&self) -> tokio::sync::MutexGuard<'_, ()> {
        self.accounts_lock.lock().await
    }

    /// Saves a `CalendarSource` list (used by backup/migration import).
    pub fn save_calendar_sources(&self, sources: &[CalendarSource]) -> Result<(), ApiError> {
        calendar_sources::save(&self.calendars_path, sources)
    }

    pub async fn backup_passphrase(&self) -> Result<Option<String>, ApiError> {
        match self.secrets.get(BACKUP_SECRET_ID).await? {
            Some(AccountSecrets::BackupPassphrase { passphrase }) => {
                Ok((!passphrase.is_empty()).then_some(passphrase))
            }
            Some(_) => Err(ApiError::internal(
                "backup",
                "secret de sauvegarde incompatible : mot de passe attendu",
            )),
            None => Ok(None),
        }
    }

    pub async fn set_backup_passphrase(&self, passphrase: &str) -> Result<(), ApiError> {
        self.secrets
            .put(
                BACKUP_SECRET_ID,
                &AccountSecrets::BackupPassphrase {
                    passphrase: passphrase.to_string(),
                },
            )
            .await
    }

    pub async fn remove_backup_passphrase(&self) -> Result<(), ApiError> {
        self.secrets.delete(BACKUP_SECRET_ID).await
    }

    pub async fn oauth_provider_credentials(
        &self,
        provider: &str,
    ) -> Result<Option<(String, String)>, ApiError> {
        let key = format!("oauth:provider:{}", provider.to_ascii_lowercase());
        match self.secrets.get(&key).await? {
            Some(AccountSecrets::OAuthProvider {
                client_id,
                client_secret,
            }) => {
                let id = client_id.trim().to_string();
                let secret = client_secret.trim().to_string();
                Ok((!id.is_empty()).then_some((id, secret)))
            }
            Some(_) => Err(ApiError::internal(
                "oauth",
                "secret fournisseur OAuth2 incompatible",
            )),
            None => Ok(None),
        }
    }

    pub async fn set_oauth_provider_credentials(
        &self,
        provider: &str,
        client_id: &str,
        client_secret: &str,
    ) -> Result<(), ApiError> {
        let key = format!("oauth:provider:{}", provider.to_ascii_lowercase());
        self.secrets
            .put(
                &key,
                &AccountSecrets::OAuthProvider {
                    client_id: client_id.trim().to_string(),
                    client_secret: client_secret.trim().to_string(),
                },
            )
            .await
    }

    pub async fn remove_oauth_provider_credentials(&self, provider: &str) -> Result<(), ApiError> {
        let key = format!("oauth:provider:{}", provider.to_ascii_lowercase());
        self.secrets.delete(&key).await
    }

    /// Fournisseurs OAuth2 prêts sur ce serveur (variable d'environnement ou
    /// identifiants enregistrés dans le coffre).
    pub async fn configured_oauth_providers(&self) -> Vec<&'static str> {
        let mut providers = Vec::new();
        for provider in ["google", "microsoft"] {
            let has_env = crate::oauth_flow::env_provider_credentials(provider)
                .0
                .is_some();
            let has_saved = self
                .oauth_provider_credentials(provider)
                .await
                .ok()
                .flatten()
                .is_some();
            if has_env || has_saved {
                providers.push(provider);
            }
        }
        providers
    }

    pub async fn decision_api_key(&self) -> Result<Option<String>, ApiError> {
        match self.secrets.get(decision::SECRET_ID).await? {
            Some(AccountSecrets::AiDecision { api_key }) => {
                let trimmed = api_key.trim().to_string();
                Ok((!trimmed.is_empty()).then_some(trimmed))
            }
            Some(_) => Err(ApiError::internal(
                "decision",
                "secret du modèle de décision incompatible : clé API attendue",
            )),
            None => Ok(None),
        }
    }

    pub async fn set_decision_api_key(&self, api_key: &str) -> Result<(), ApiError> {
        self.secrets
            .put(
                decision::SECRET_ID,
                &AccountSecrets::AiDecision {
                    api_key: api_key.trim().to_string(),
                },
            )
            .await
    }

    pub async fn remove_decision_api_key(&self) -> Result<(), ApiError> {
        self.secrets.delete(decision::SECRET_ID).await
    }
}

fn env_url() -> String {
    std::env::var("LAVANDE_MAIL_PUBLIC_URL")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| {
            let bind =
                std::env::var("LAVANDE_MAIL_BIND").unwrap_or_else(|_| "127.0.0.1:8790".to_string());
            format!("http://{bind}")
        })
        .trim_end_matches('/')
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::discovery::DiscoveryEndpoints;
    use crate::secrets::SecretBackend;
    use lavande_mail::config::{Encryption, Endpoint};

    fn config(id: &str, label: &str) -> AccountConfig {
        let endpoint = Endpoint {
            host: "imap.lavande.fr".to_string(),
            port: 993,
            encryption: Encryption::Tls,
        };
        AccountConfig {
            id: id.to_string(),
            label: label.to_string(),
            email: format!("{id}@lavande.fr"),
            username: format!("{id}@lavande.fr"),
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
        }
    }

    async fn state() -> (tempfile::TempDir, AppState) {
        let directory = tempfile::tempdir().expect("répertoire temporaire");
        let state = AppState::open_with(
            directory.path(),
            TlsOptions::default(),
            DiscoveryEndpoints::default(),
            SecretBackend::File,
        )
        .await
        .expect("état");
        (directory, state)
    }

    #[tokio::test]
    async fn concurrent_additions_of_the_same_id_leave_one_account() {
        let (_directory, state) = state().await;
        let candidate = config("perso", "Perso");
        let (first, second) = tokio::join!(
            state.add_account(&candidate, &[]),
            state.add_account(&candidate, &[])
        );
        let outcomes = [first, second];
        assert_eq!(outcomes.iter().filter(|result| result.is_ok()).count(), 1);
        assert!(outcomes
            .iter()
            .any(|result| matches!(result, Err(error) if error.status() == StatusCode::CONFLICT)));
        assert_eq!(state.stored_accounts().expect("comptes").len(), 1);
    }

    #[tokio::test]
    async fn the_cache_sees_the_new_label_after_a_rename() {
        let (_directory, state) = state().await;
        state
            .add_account(&config("perso", "Perso"), &[])
            .await
            .expect("compte");
        assert_eq!(
            state.stored_account("perso").expect("compte").label,
            "Perso"
        );
        state
            .rename_account("perso", "Prosp")
            .await
            .expect("renommage");
        assert_eq!(
            state.stored_account("perso").expect("compte").label,
            "Prosp"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_failed_account_write_restores_the_previous_password() {
        use std::os::unix::fs::PermissionsExt;

        let (directory, mut state) = state().await;
        state
            .add_account(&config("perso", "Perso"), &[])
            .await
            .expect("compte");
        state.mark_reauth_required("perso").await.expect("drapeau");
        let read_only = directory.path().join("ro");
        fs::create_dir(&read_only).expect("répertoire");
        fs::rename(
            directory.path().join(ACCOUNTS_FILE),
            read_only.join(ACCOUNTS_FILE),
        )
        .expect("déplacement");
        state.set_accounts_path(read_only.join(ACCOUNTS_FILE));
        fs::set_permissions(&read_only, fs::Permissions::from_mode(0o500)).expect("permissions");

        let error = state
            .update_account_password("perso", "nouveau-mdp", None)
            .await
            .expect_err("écriture refusée");
        fs::set_permissions(&read_only, fs::Permissions::from_mode(0o700)).expect("permissions");

        assert_eq!(error.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(
            state.secrets().get("perso").await.expect("coffre"),
            Some(AccountSecrets::Password {
                password: "secret".to_string()
            })
        );
        assert!(state.stored_account("perso").expect("compte").needs_reauth);
    }
}
