//! Format de bundle partagé (`LavandeBundle`), chiffrement d'archive (`.lavande`)
//! et sauvegarde automatique planifiée.
//!
//! Format binaire `.lavande` (v1) :
//! - `0..4`   : magie `LVBK`
//! - `4..6`   : version `1` (u16 big-endian)
//! - `6..10`  : Argon2id `m_cost` KiB (u32 BE, défaut 65536 = 64 Mio)
//! - `10..14` : Argon2id `t_cost` itérations (u32 BE, défaut 3)
//! - `14..18` : Argon2id `p_cost` parallélisme (u32 BE, défaut 1)
//! - `18..34` : sel aléatoire (16 octets)
//! - `34..58` : nonce XChaCha20-Poly1305 (24 octets)
//! - `58..`   : texte chiffré + tag Poly1305 du JSON gzippé (`AAD = octets 0..34`)

use std::collections::HashSet;
use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use argon2::{Algorithm, Argon2, Params, Version};
use base64::Engine;
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use chrono::{DateTime, Utc};
use flate2::read::GzDecoder;
use flate2::write::GzEncoder;
use flate2::Compression;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zeroize::Zeroizing;

use crate::calendar_sources::{self, CalendarSource};
use crate::config_file::{StoredAccount, StoredAuth};
use crate::copilot::CopilotTokens;
use crate::decision::DecisionConfig;
use crate::error::ApiError;
use crate::events::Event;
use crate::llm::{self, LlmConfig};
use crate::oauth_flow::{self, is_loopback_url};
use crate::private_file;
use crate::secrets::AccountSecrets;
use crate::state::AppState;

pub const BUNDLE_VERSION: u32 = 1;
pub const ARCHIVE_MAGIC: &[u8; 4] = b"LVBK";
pub const ARCHIVE_FORMAT_VERSION: u16 = 1;
pub const ARCHIVE_EXTENSION: &str = ".lavande";
pub const AUTO_BACKUP_PREFIX: &str = "lavande-auto-";

const SALT_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const AAD_LEN: usize = 4 + 2 + 4 + 4 + 4 + SALT_LEN; // 34 octets
const HEADER_LEN: usize = AAD_LEN + NONCE_LEN; // 58 octets

/// Paramètres Argon2id par défaut (recommandation OWASP : 64 Mio, 3 passes, 1 thread).
pub const DEFAULT_KDF_M_COST: u32 = 65_536;
pub const DEFAULT_KDF_T_COST: u32 = 3;
pub const DEFAULT_KDF_P_COST: u32 = 1;

/// Bornes anti-DoS à la lecture d'une archive externe.
const MIN_KDF_M_COST: u32 = 8;
const MAX_KDF_M_COST: u32 = 524_288; // 512 Mio
const MIN_KDF_T_COST: u32 = 1;
const MAX_KDF_T_COST: u32 = 20;
const MIN_KDF_P_COST: u32 = 1;
const MAX_KDF_P_COST: u32 = 16;

/// Plafond de décompression JSON (256 Mio) contre les bombes gzip.
const MAX_DECOMPRESSED_BYTES: u64 = 256 * 1024 * 1024;
/// Longueur minimale de la phrase secrète au chiffrement.
pub const MIN_PASSPHRASE_LEN: usize = 8;

/// Bornes du planificateur de sauvegarde automatique.
pub const MIN_INTERVAL_HOURS: u32 = 1;
pub const MAX_INTERVAL_HOURS: u32 = 24 * 30;
pub const DEFAULT_INTERVAL_HOURS: u32 = 24;
pub const MIN_RETENTION: usize = 1;
pub const MAX_RETENTION: usize = 100;
pub const DEFAULT_RETENTION: usize = 7;

const SCHEDULER_TICK: Duration = Duration::from_secs(15 * 60);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KdfParams {
    pub m_cost: u32,
    pub t_cost: u32,
    pub p_cost: u32,
}

impl Default for KdfParams {
    fn default() -> Self {
        Self {
            m_cost: DEFAULT_KDF_M_COST,
            t_cost: DEFAULT_KDF_T_COST,
            p_cost: DEFAULT_KDF_P_COST,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BundleSource {
    Local,
    Server,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MergeStrategy {
    #[default]
    Merge,
    Replace,
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupScope {
    #[serde(default = "default_true")]
    pub accounts: bool,
    /// Si présent, limite la migration/restauration à ces identifiants de comptes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_ids: Option<Vec<String>>,
    #[serde(default = "default_true")]
    pub llm: bool,
    #[serde(default = "default_true")]
    pub decision: bool,
    #[serde(default = "default_true")]
    pub calendars: bool,
    #[serde(default = "default_true")]
    pub planning: bool,
    #[serde(default = "default_true")]
    pub pgp: bool,
    #[serde(default = "default_true")]
    pub prefs: bool,
    #[serde(default)]
    pub mail_cache: bool,
}

impl Default for BackupScope {
    fn default() -> Self {
        Self {
            accounts: true,
            account_ids: None,
            llm: true,
            decision: true,
            calendars: true,
            planning: true,
            pgp: true,
            prefs: true,
            mail_cache: false,
        }
    }
}

impl BackupScope {
    pub fn allows_account(&self, id: &str) -> bool {
        if !self.accounts {
            return false;
        }
        match &self.account_ids {
            None => true,
            Some(ids) => ids.iter().any(|allowed| allowed == id),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct LavandeBundle {
    pub version: u32,
    pub created_at: String,
    pub app_version: String,
    pub source_kind: BundleSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_public_url: Option<String>,
    #[serde(default)]
    pub sections: BundleSections,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BundleSections {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accounts: Option<Vec<BundledAccount>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub llm: Option<BundledLlm>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision: Option<BundledDecision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendars: Option<BundledCalendars>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planning: Option<BundledPlanning>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pgp: Option<Vec<BundledPgpKey>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "backup_prefs"
    )]
    pub prefs: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mail_cache: Option<BundledMailCache>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BundledAccount {
    pub account: StoredAccount,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secrets: Option<AccountSecrets>,
    #[serde(default = "default_true")]
    pub pgp_enabled: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BundledCopilot {
    pub github_token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copilot_token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub login: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BundledLlm {
    pub config: LlmConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copilot: Option<BundledCopilot>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BundledDecision {
    pub config: DecisionConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BundledCalendarSource {
    pub source: CalendarSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credentials: Option<AccountSecrets>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BundledCalendars {
    #[serde(default)]
    pub sources: Vec<BundledCalendarSource>,
    #[serde(default)]
    pub definitions: Vec<Value>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct BundledPlanning {
    #[serde(default)]
    pub tasks: Vec<Value>,
    #[serde(default)]
    pub suggestions: Vec<Value>,
    #[serde(default)]
    pub events: Vec<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BundledPgpKey {
    pub fingerprint: String,
    pub user_id: String,
    pub public: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secret: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BundledMailCache {
    pub mail_db_base64: String,
    #[serde(default)]
    pub message_count: usize,
    #[serde(default)]
    pub raw_bytes: usize,
}

/// Données détenues par le front en mode local (ou réglages d'affichage client)
/// injectées lors d'un export ou d'une migration, et rendues au front lors d'un
/// import en mode local.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ClientBackupData {
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        with = "backup_prefs"
    )]
    pub prefs: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub llm: Option<ClientLlmData>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendar_definitions: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub planning: Option<BundledPlanning>,
}

// Les anciens clichés contiennent aussi une copie libre de lavande.prefs.decision.
mod backup_prefs {
    use super::*;

    fn sanitized(mut prefs: Option<Value>) -> Option<Value> {
        if let Some(decision) = prefs
            .as_mut()
            .and_then(|prefs| prefs.get_mut("decision"))
            .and_then(Value::as_object_mut)
        {
            decision.retain(|key, _| !key.starts_with("rspamd"));
        }
        prefs
    }

    pub fn deserialize<'de, D: serde::Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<Value>, D::Error> {
        Option::<Value>::deserialize(deserializer).map(sanitized)
    }

    pub fn serialize<S: serde::Serializer>(
        prefs: &Option<Value>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        sanitized(prefs.clone()).serialize(serializer)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ClientLlmData {
    pub config: LlmConfig,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_key: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct InventoryAccount {
    pub id: String,
    pub label: String,
    pub email: String,
    pub auth_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth_provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    pub needs_reauth: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackupInventory {
    pub source_kind: BundleSource,
    pub public_url: String,
    pub oauth_providers: Vec<String>,
    pub accounts: Vec<InventoryAccount>,
    pub has_llm: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub llm_provider: Option<String>,
    pub has_decision: bool,
    pub custom_categories_count: usize,
    pub calendar_sources_count: usize,
    pub calendar_definitions_count: usize,
    pub planning_tasks_count: usize,
    pub planning_suggestions_count: usize,
    pub planning_events_count: usize,
    pub pgp_keys_count: usize,
    pub has_prefs: bool,
    pub mail_cache_messages: usize,
    pub mail_cache_bytes: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct InspectedAccount {
    pub id: String,
    pub label: String,
    pub email: String,
    pub auth_kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth_provider: Option<String>,
    pub already_exists: bool,
    pub needs_reauth_on_target: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reauth_reason: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BundleInspection {
    pub version: u32,
    pub created_at: String,
    pub app_version: String,
    pub source_kind: BundleSource,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_public_url: Option<String>,
    pub accounts: Vec<InspectedAccount>,
    pub has_llm: bool,
    pub has_decision: bool,
    pub custom_categories_count: usize,
    pub calendar_sources_count: usize,
    pub calendar_definitions_count: usize,
    pub planning_tasks_count: usize,
    pub planning_suggestions_count: usize,
    pub planning_events_count: usize,
    pub pgp_keys_count: usize,
    pub has_prefs: bool,
    pub has_mail_cache: bool,
    pub mail_cache_messages: usize,
    pub mail_cache_bytes: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ReauthNotice {
    pub id: String,
    pub label: String,
    pub email: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub oauth_provider: Option<String>,
    pub reason: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct ImportReport {
    pub accounts_imported: usize,
    pub accounts_updated: usize,
    pub accounts_skipped: usize,
    pub accounts_needing_reauth: Vec<ReauthNotice>,
    pub llm_imported: bool,
    pub decision_imported: bool,
    pub calendar_sources_imported: usize,
    pub calendar_definitions_imported: usize,
    pub planning_tasks_imported: usize,
    pub planning_suggestions_imported: usize,
    pub planning_events_imported: usize,
    pub pgp_keys_imported: usize,
    pub prefs_imported: bool,
    pub mail_cache_restored: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_restore: Option<ClientBackupData>,
}

fn default_interval_hours() -> u32 {
    DEFAULT_INTERVAL_HOURS
}

fn default_retention() -> usize {
    DEFAULT_RETENTION
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupScheduleConfig {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_interval_hours")]
    pub interval_hours: u32,
    #[serde(default = "default_retention")]
    pub retention: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub directory: Option<String>,
    #[serde(default)]
    pub scope: BackupScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_run_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

impl Default for BackupScheduleConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            interval_hours: DEFAULT_INTERVAL_HOURS,
            retention: DEFAULT_RETENTION,
            directory: None,
            scope: BackupScope::default(),
            last_run_at: None,
            last_error: None,
        }
    }
}

impl BackupScheduleConfig {
    pub fn normalized(mut self) -> Self {
        self.interval_hours = self
            .interval_hours
            .clamp(MIN_INTERVAL_HOURS, MAX_INTERVAL_HOURS);
        self.retention = self.retention.clamp(MIN_RETENTION, MAX_RETENTION);
        self.directory = self
            .directory
            .map(|dir| dir.trim().to_string())
            .filter(|dir| !dir.is_empty());
        self
    }

    pub fn resolved_directory(&self, data_dir: &Path) -> PathBuf {
        match &self.directory {
            Some(custom) => PathBuf::from(custom),
            None => data_dir.join("backups"),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PublicBackupSchedule {
    pub config: BackupScheduleConfig,
    pub has_passphrase: bool,
    pub resolved_directory: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct BackupFileInfo {
    pub filename: String,
    pub size_bytes: u64,
    pub created_at: String,
}

// Chiffrement / déchiffrement d'archive `.lavande`

pub fn validate_passphrase(passphrase: &str) -> Result<(), ApiError> {
    if passphrase.chars().count() < MIN_PASSPHRASE_LEN {
        return Err(ApiError::bad_request(
            "backup",
            format!(
                "le mot de passe de sauvegarde doit contenir au moins {MIN_PASSPHRASE_LEN} caractères"
            ),
        ));
    }
    Ok(())
}

fn derive_key(
    passphrase: &str,
    salt: &[u8],
    kdf: KdfParams,
) -> Result<Zeroizing<[u8; 32]>, ApiError> {
    if !(MIN_KDF_M_COST..=MAX_KDF_M_COST).contains(&kdf.m_cost)
        || !(MIN_KDF_T_COST..=MAX_KDF_T_COST).contains(&kdf.t_cost)
        || !(MIN_KDF_P_COST..=MAX_KDF_P_COST).contains(&kdf.p_cost)
    {
        return Err(ApiError::bad_request(
            "backup",
            "paramètres de dérivation de clé invalides dans l'archive",
        ));
    }
    let params = Params::new(kdf.m_cost, kdf.t_cost, kdf.p_cost, Some(32))
        .map_err(|error| ApiError::internal("backup", format!("paramètres Argon2 : {error}")))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(passphrase.as_bytes(), salt, &mut *key)
        .map_err(|error| ApiError::internal("backup", format!("dérivation de clé : {error}")))?;
    Ok(key)
}

pub fn encrypt_bundle(bundle: &LavandeBundle, passphrase: &str) -> Result<Vec<u8>, ApiError> {
    encrypt_bundle_with_kdf(bundle, passphrase, KdfParams::default())
}

pub fn encrypt_bundle_with_kdf(
    bundle: &LavandeBundle,
    passphrase: &str,
    kdf: KdfParams,
) -> Result<Vec<u8>, ApiError> {
    validate_passphrase(passphrase)?;
    let json = Zeroizing::new(serde_json::to_vec(bundle).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation bundle : {error}"))
    })?);

    let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(&json)
        .map_err(|error| ApiError::internal("backup", format!("compression bundle : {error}")))?;
    let compressed =
        Zeroizing::new(encoder.finish().map_err(|error| {
            ApiError::internal("backup", format!("finalisation gzip : {error}"))
        })?);
    seal_compressed(&compressed, passphrase, kdf)
}

/// En-tête, chiffrement et assemblage d'une charge gzip déjà compressée.
fn seal_compressed(
    compressed: &[u8],
    passphrase: &str,
    kdf: KdfParams,
) -> Result<Vec<u8>, ApiError> {
    let mut salt = [0u8; SALT_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    rand::rngs::OsRng.fill_bytes(&mut salt);
    rand::rngs::OsRng.fill_bytes(&mut nonce);

    let mut header = Vec::with_capacity(HEADER_LEN);
    header.extend_from_slice(ARCHIVE_MAGIC);
    header.extend_from_slice(&ARCHIVE_FORMAT_VERSION.to_be_bytes());
    header.extend_from_slice(&kdf.m_cost.to_be_bytes());
    header.extend_from_slice(&kdf.t_cost.to_be_bytes());
    header.extend_from_slice(&kdf.p_cost.to_be_bytes());
    header.extend_from_slice(&salt);
    debug_assert_eq!(header.len(), AAD_LEN);

    let key = derive_key(passphrase, &salt, kdf)?;
    let cipher = XChaCha20Poly1305::new((&*key).into());
    let ciphertext = cipher
        .encrypt(
            XNonce::from_slice(&nonce),
            Payload {
                msg: compressed,
                aad: &header,
            },
        )
        .map_err(|error| ApiError::internal("backup", format!("chiffrement archive : {error}")))?;

    let mut out = Vec::with_capacity(HEADER_LEN + ciphertext.len());
    out.extend_from_slice(&header);
    out.extend_from_slice(&nonce);
    out.extend_from_slice(&ciphertext);
    Ok(out)
}

pub fn decrypt_bundle(archive: &[u8], passphrase: &str) -> Result<LavandeBundle, ApiError> {
    if archive.len() <= HEADER_LEN || &archive[..4] != ARCHIVE_MAGIC {
        return Err(ApiError::bad_request(
            "backup",
            "fichier non reconnu : il ne s'agit pas d'une sauvegarde Lavande (.lavande)",
        ));
    }
    let version = u16::from_be_bytes([archive[4], archive[5]]);
    if version != ARCHIVE_FORMAT_VERSION {
        return Err(ApiError::bad_request(
            "backup",
            format!("version d'archive non prise en charge (v{version})"),
        ));
    }
    let kdf = KdfParams {
        m_cost: u32::from_be_bytes([archive[6], archive[7], archive[8], archive[9]]),
        t_cost: u32::from_be_bytes([archive[10], archive[11], archive[12], archive[13]]),
        p_cost: u32::from_be_bytes([archive[14], archive[15], archive[16], archive[17]]),
    };
    let salt = &archive[18..34];
    let aad = &archive[..AAD_LEN];
    let nonce = &archive[AAD_LEN..HEADER_LEN];
    let ciphertext = &archive[HEADER_LEN..];

    if passphrase.is_empty() {
        return Err(ApiError::bad_request(
            "backup",
            "saisis le mot de passe pour déchiffrer cette sauvegarde",
        ));
    }

    let key = derive_key(passphrase, salt, kdf)?;
    let cipher = XChaCha20Poly1305::new((&*key).into());
    let compressed = Zeroizing::new(
        cipher
            .decrypt(
                XNonce::from_slice(nonce),
                Payload {
                    msg: ciphertext,
                    aad,
                },
            )
            .map_err(|_| {
                ApiError::bad_request(
                    "backup",
                    "mot de passe incorrect ou fichier de sauvegarde corrompu",
                )
            })?,
    );

    let mut decoder = GzDecoder::new(compressed.as_slice());
    let mut json = Vec::new();
    let mut chunk = [0u8; 64 * 1024];
    loop {
        let read = decoder.read(&mut chunk).map_err(|error| {
            ApiError::bad_request("backup", format!("archive illisible : {error}"))
        })?;
        if read == 0 {
            break;
        }
        if (json.len() as u64) + (read as u64) > MAX_DECOMPRESSED_BYTES {
            return Err(ApiError::bad_request(
                "backup",
                "archive décompressée trop volumineuse",
            ));
        }
        json.extend_from_slice(&chunk[..read]);
    }
    let bundle: LavandeBundle = serde_json::from_slice(&json).map_err(|error| {
        ApiError::bad_request(
            "backup",
            format!("contenu de sauvegarde invalide : {error}"),
        )
    })?;
    if bundle.version != BUNDLE_VERSION {
        return Err(ApiError::bad_request(
            "backup",
            format!(
                "version de bundle non prise en charge (v{})",
                bundle.version
            ),
        ));
    }
    Ok(bundle)
}

// Détection fournisseur OAuth & besoin de ré-authentification

pub fn oauth_provider_name(token_endpoint: &str) -> Option<&'static str> {
    let lower = token_endpoint.to_ascii_lowercase();
    if lower.contains("googleapis.com") {
        Some("google")
    } else if lower.contains("microsoftonline.com") || lower.contains("live.com") {
        Some("microsoft")
    } else if !lower.trim().is_empty() {
        Some("custom")
    } else {
        None
    }
}

pub fn account_auth_summary(
    account: &StoredAccount,
) -> (&'static str, Option<&'static str>, Option<String>) {
    match &account.auth {
        StoredAuth::Password { .. } => ("password", None, None),
        StoredAuth::OAuth2 {
            client_id,
            token_endpoint,
            ..
        } => (
            "oauth2",
            oauth_provider_name(token_endpoint),
            Some(client_id.clone()),
        ),
    }
}

/// Détermine si un compte importé devra être ré-authentifié sur cette instance
/// (typiquement Google OAuth migré entre poste local et serveur HTTPS).
pub fn evaluate_target_reauth(
    bundled: &BundledAccount,
    source_kind: BundleSource,
    target_public_url: &str,
) -> (bool, Option<String>, Option<String>) {
    let target_is_server = !is_loopback_url(target_public_url);
    match &bundled.account.auth {
        StoredAuth::Password { .. } => {
            if bundled.secrets.is_none() {
                return (
                    true,
                    Some("Mot de passe absent de la sauvegarde".to_string()),
                    None,
                );
            }
            (false, None, None)
        }
        StoredAuth::OAuth2 {
            client_id,
            token_endpoint,
            ..
        } => {
            let provider = oauth_provider_name(token_endpoint);
            if provider == Some("google") {
                if target_is_server {
                    let (env_id, _) = oauth_flow::env_provider_credentials("google");
                    if let Some(server_client_id) = env_id {
                        if server_client_id != *client_id {
                            return (
                                true,
                                Some(
                                    "Client OAuth Google différent entre la source et le serveur"
                                        .to_string(),
                                ),
                                Some(server_client_id),
                            );
                        }
                    } else if source_kind == BundleSource::Local {
                        return (
                            true,
                            Some(
                                "Compte Google migré en mode serveur : une ré-authentification est requise"
                                    .to_string(),
                            ),
                            None,
                        );
                    }
                } else if source_kind == BundleSource::Server {
                    return (
                        true,
                        Some(
                            "Client OAuth Google serveur différent du client bureau local"
                                .to_string(),
                        ),
                        None,
                    );
                }
            }
            if bundled.account.needs_reauth || bundled.secrets.is_none() {
                return (
                    true,
                    Some("Jeton OAuth absent ou expiré : reconnexion requise".to_string()),
                    None,
                );
            }
            (false, None, None)
        }
    }
}

// Inventaire, inspection, collecte & import sur `AppState`

pub async fn daemon_inventory(
    state: &AppState,
    source_kind: BundleSource,
    client_snapshot: Option<&ClientBackupData>,
) -> Result<BackupInventory, ApiError> {
    let stored = state.stored_accounts()?;
    let accounts = stored
        .iter()
        .map(|account| {
            let (auth_kind, oauth_provider, client_id) = account_auth_summary(account);
            InventoryAccount {
                id: account.id.clone(),
                label: account.label.clone(),
                email: account.email.clone(),
                auth_kind: auth_kind.to_string(),
                oauth_provider: oauth_provider.map(str::to_string),
                client_id,
                needs_reauth: account.needs_reauth,
            }
        })
        .collect();

    let llm_cfg = llm::load_config(state).await?;
    let llm_has_key = llm::api_key(state).await?.is_some();
    let copilot_connected = state.copilot_tokens().await?.is_some();
    let daemon_has_llm = !llm_cfg.model.is_empty() || llm_has_key || copilot_connected;
    let client_has_llm = client_snapshot
        .and_then(|c| c.llm.as_ref())
        .is_some_and(|l| !l.config.model.is_empty() || !l.config.endpoint.is_empty());
    let has_llm = daemon_has_llm || client_has_llm;
    let llm_provider = if daemon_has_llm {
        Some(
            serde_json::to_value(llm_cfg.provider)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_else(|| "custom".to_string()),
        )
    } else {
        client_snapshot.and_then(|c| c.llm.as_ref()).and_then(|l| {
            serde_json::to_value(l.config.provider)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
        })
    };

    let decision_cfg = state.decision_config()?;
    let decision_has_key = state.decision_api_key().await?.is_some();
    let has_decision = decision_cfg.enabled
        || decision_has_key
        || !decision_cfg.custom_categories.is_empty()
        || !decision_cfg.trusted_senders.is_empty()
        || !decision_cfg.trusted_domains.is_empty();

    let calendar_sources = state.calendar_sources()?;
    let pgp_keys = state.pgp().keys()?;
    let mail_cache_messages = state.store().message_count()?;
    let mail_cache_bytes = fs::metadata(state.data_dir().join(crate::state::DATABASE_FILE))
        .map(|meta| meta.len())
        .unwrap_or(0);

    let calendar_definitions_count = client_snapshot
        .and_then(|c| c.calendar_definitions.as_ref())
        .map_or(0, Vec::len);
    let (planning_tasks_count, planning_suggestions_count, planning_events_count) = client_snapshot
        .and_then(|c| c.planning.as_ref())
        .map_or((0, 0, 0), |p| {
            (p.tasks.len(), p.suggestions.len(), p.events.len())
        });
    let has_prefs = client_snapshot.and_then(|c| c.prefs.as_ref()).is_some();

    Ok(BackupInventory {
        source_kind,
        public_url: state.public_url().to_string(),
        oauth_providers: state
            .configured_oauth_providers()
            .await
            .into_iter()
            .map(str::to_string)
            .collect(),
        accounts,
        has_llm,
        llm_provider,
        has_decision,
        custom_categories_count: decision_cfg.custom_categories.len(),
        calendar_sources_count: calendar_sources.len(),
        calendar_definitions_count,
        planning_tasks_count,
        planning_suggestions_count,
        planning_events_count,
        pgp_keys_count: pgp_keys.len(),
        has_prefs,
        mail_cache_messages,
        mail_cache_bytes,
    })
}

pub fn inspect_bundle(
    state: &AppState,
    bundle: &LavandeBundle,
) -> Result<BundleInspection, ApiError> {
    let existing = state.stored_accounts()?;
    let accounts = bundle
        .sections
        .accounts
        .as_deref()
        .unwrap_or(&[])
        .iter()
        .map(|bundled| {
            let (auth_kind, oauth_provider, _) = account_auth_summary(&bundled.account);
            let already_exists = existing.iter().any(|known| {
                known.id == bundled.account.id
                    || known.email.eq_ignore_ascii_case(&bundled.account.email)
            });
            let (needs_reauth_on_target, reauth_reason, _) =
                evaluate_target_reauth(bundled, bundle.source_kind, state.public_url());
            InspectedAccount {
                id: bundled.account.id.clone(),
                label: bundled.account.label.clone(),
                email: bundled.account.email.clone(),
                auth_kind: auth_kind.to_string(),
                oauth_provider: oauth_provider.map(str::to_string),
                already_exists,
                needs_reauth_on_target,
                reauth_reason,
            }
        })
        .collect();

    let custom_categories_count = bundle
        .sections
        .decision
        .as_ref()
        .map_or(0, |d| d.config.custom_categories.len());
    let (calendar_sources_count, calendar_definitions_count) = bundle
        .sections
        .calendars
        .as_ref()
        .map_or((0, 0), |c| (c.sources.len(), c.definitions.len()));
    let (planning_tasks_count, planning_suggestions_count, planning_events_count) =
        bundle.sections.planning.as_ref().map_or((0, 0, 0), |p| {
            (p.tasks.len(), p.suggestions.len(), p.events.len())
        });
    let pgp_keys_count = bundle.sections.pgp.as_ref().map_or(0, Vec::len);
    let (has_mail_cache, mail_cache_messages, mail_cache_bytes) = bundle
        .sections
        .mail_cache
        .as_ref()
        .map_or((false, 0, 0), |c| (true, c.message_count, c.raw_bytes));

    Ok(BundleInspection {
        version: bundle.version,
        created_at: bundle.created_at.clone(),
        app_version: bundle.app_version.clone(),
        source_kind: bundle.source_kind,
        source_public_url: bundle.source_public_url.clone(),
        accounts,
        has_llm: bundle.sections.llm.is_some(),
        has_decision: bundle.sections.decision.is_some(),
        custom_categories_count,
        calendar_sources_count,
        calendar_definitions_count,
        planning_tasks_count,
        planning_suggestions_count,
        planning_events_count,
        pgp_keys_count,
        has_prefs: bundle.sections.prefs.is_some(),
        has_mail_cache,
        mail_cache_messages,
        mail_cache_bytes,
    })
}

pub async fn collect_daemon_bundle(
    state: &AppState,
    scope: &BackupScope,
    source_kind: BundleSource,
    client_data: Option<&ClientBackupData>,
) -> Result<LavandeBundle, ApiError> {
    let mut sections = BundleSections::default();

    if scope.accounts {
        let mut bundled_accounts = Vec::new();
        for account in state.stored_accounts()? {
            if !scope.allows_account(&account.id) {
                continue;
            }
            let secrets = state.secrets().get(&account.id).await?;
            let pgp_enabled = state.store().pgp_enabled(&account.id).unwrap_or(true);
            bundled_accounts.push(BundledAccount {
                account,
                secrets,
                pgp_enabled,
            });
        }
        sections.accounts = Some(bundled_accounts);
    }

    if scope.llm {
        let daemon_cfg = llm::load_config(state).await?;
        let daemon_key = llm::api_key(state).await?;
        let copilot = state.copilot_tokens().await?.map(|tokens| BundledCopilot {
            github_token: tokens.github_token,
            copilot_token: tokens.copilot_token,
            expires_at: tokens.expires_at,
            login: tokens.login,
        });
        let (config, api_key) = match client_data.and_then(|c| c.llm.as_ref()) {
            Some(client_llm)
                if daemon_cfg.model.is_empty()
                    && daemon_key.is_none()
                    && (!client_llm.config.model.is_empty()
                        || !client_llm.config.endpoint.is_empty()
                        || client_llm.api_key.is_some()) =>
            {
                (
                    client_llm.config.clone().normalized(),
                    client_llm
                        .api_key
                        .as_deref()
                        .map(str::trim)
                        .filter(|k| !k.is_empty())
                        .map(str::to_string),
                )
            }
            _ => (daemon_cfg, daemon_key),
        };
        if !config.model.is_empty()
            || !config.endpoint.is_empty()
            || api_key.is_some()
            || copilot.is_some()
        {
            sections.llm = Some(BundledLlm {
                config,
                api_key,
                copilot,
            });
        }
    }

    if scope.decision {
        let config = state.decision_config()?;
        let api_key = state.decision_api_key().await?;
        sections.decision = Some(BundledDecision { config, api_key });
    }

    if scope.calendars {
        let mut sources = Vec::new();
        for source in state.calendar_sources()? {
            let credentials = if source.account_id.is_none() {
                state
                    .secrets()
                    .get(&calendar_sources::secret_id(&source.id))
                    .await?
            } else {
                None
            };
            sources.push(BundledCalendarSource {
                source,
                credentials,
            });
        }
        let definitions = client_data
            .and_then(|c| c.calendar_definitions.clone())
            .unwrap_or_default();
        sections.calendars = Some(BundledCalendars {
            sources,
            definitions,
        });
    }

    if scope.planning {
        if let Some(planning) = client_data.and_then(|c| c.planning.clone()) {
            sections.planning = Some(planning);
        }
    }

    if scope.pgp {
        let exported = state.pgp().export_all_for_backup().await?;
        let keys = exported
            .into_iter()
            .map(|(fingerprint, user_id, public, secret)| BundledPgpKey {
                fingerprint,
                user_id,
                public,
                secret,
            })
            .collect();
        sections.pgp = Some(keys);
    }

    if scope.prefs {
        if let Some(prefs) = client_data.and_then(|c| c.prefs.clone()) {
            sections.prefs = Some(prefs);
        }
    }

    if scope.mail_cache {
        let message_count = state.store().message_count()?;
        let bytes = state.store().snapshot_bytes()?;
        let raw_bytes = bytes.len();
        let mail_db_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        sections.mail_cache = Some(BundledMailCache {
            mail_db_base64,
            message_count,
            raw_bytes,
        });
    }

    Ok(LavandeBundle {
        version: BUNDLE_VERSION,
        created_at: Utc::now().to_rfc3339(),
        app_version: crate::VERSION.to_string(),
        source_kind,
        source_public_url: Some(state.public_url().to_string()),
        sections,
    })
}

/// Applique les sections démon (`accounts`, `llm`, `decision`, `calendars.sources`,
/// `pgp`, `mail_cache`) d'un bundle sur `AppState`. Les sections purement serveur
/// (`ServerDb`) ou client (`localStorage`) sont traitées par l'appelant.
pub async fn apply_daemon_bundle(
    state: &Arc<AppState>,
    bundle: &LavandeBundle,
    scope: &BackupScope,
    strategy: MergeStrategy,
) -> Result<ImportReport, ApiError> {
    let mut report = ImportReport::default();

    // 1. Cache des mails en premier : les comptes importés ensuite garantissent
    //    la cohérence de la table `accounts` et des interrupteurs PGP.
    if scope.mail_cache {
        if let Some(cache) = &bundle.sections.mail_cache {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(cache.mail_db_base64.trim())
                .map_err(|error| {
                    ApiError::bad_request(
                        "backup",
                        format!("cache mail base64 illisible : {error}"),
                    )
                })?;
            state
                .store()
                .restore_from_bytes(&bytes, strategy == MergeStrategy::Replace)?;
            report.mail_cache_restored = true;
        }
    }

    // 2. Comptes mail + secrets + détection ré-auth OAuth.
    if scope.accounts {
        if let Some(bundled_accounts) = &bundle.sections.accounts {
            let accounts_lock = state.lock_accounts().await;
            let mut accounts = state.stored_accounts()?;
            let mut to_watch = Vec::new();
            for bundled in bundled_accounts {
                if !scope.allows_account(&bundled.account.id) {
                    continue;
                }
                let existing_idx = accounts.iter().position(|known| {
                    known.id == bundled.account.id
                        || known.email.eq_ignore_ascii_case(&bundled.account.email)
                });
                if existing_idx.is_some() && strategy == MergeStrategy::Merge {
                    report.accounts_skipped += 1;
                    continue;
                }

                let mut incoming = bundled.account.clone();
                // Retire tout secret inline par précaution.
                let _ = incoming.take_secrets();

                let (needs_reauth, reason, target_client_id) =
                    evaluate_target_reauth(bundled, bundle.source_kind, state.public_url());
                if let Some(new_client_id) = target_client_id {
                    if let StoredAuth::OAuth2 {
                        ref mut client_id, ..
                    } = incoming.auth
                    {
                        *client_id = new_client_id;
                    }
                }
                incoming.needs_reauth = needs_reauth;

                if needs_reauth {
                    let _ = state.secrets().delete(&incoming.id).await;
                    let (_, oauth_provider, _) = account_auth_summary(&incoming);
                    report.accounts_needing_reauth.push(ReauthNotice {
                        id: incoming.id.clone(),
                        label: incoming.label.clone(),
                        email: incoming.email.clone(),
                        oauth_provider: oauth_provider.map(str::to_string),
                        reason: reason.unwrap_or_else(|| {
                            "Reconnexion requise sur cette instance".to_string()
                        }),
                    });
                } else if let Some(secrets) = &bundled.secrets {
                    state.secrets().put(&incoming.id, secrets).await?;
                }

                state
                    .store()
                    .upsert_account(&incoming.id, &incoming.label, &incoming.email)?;
                let _ = state
                    .store()
                    .set_pgp_enabled(&incoming.id, bundled.pgp_enabled);

                if !needs_reauth {
                    if let Some(secrets) = bundled.secrets.clone() {
                        if let Ok(config) = incoming.clone().into_config(Some(secrets)) {
                            to_watch.push(config);
                        }
                    }
                }

                match existing_idx {
                    Some(index) => {
                        accounts[index] = incoming;
                        report.accounts_updated += 1;
                    }
                    None => {
                        accounts.push(incoming);
                        report.accounts_imported += 1;
                    }
                }
            }
            state.save_accounts(&mut accounts).await?;
            drop(accounts_lock);
            for config in to_watch {
                crate::events::watch_account(state, config);
            }
            if report.accounts_imported > 0 || report.accounts_updated > 0 {
                state.events().publish(Event::accounts_updated(""));
            }
        }
    }

    // 3. Configuration LLM + clé API + jetons Copilot.
    if scope.llm {
        if let Some(bundled_llm) = &bundle.sections.llm {
            let existing_cfg = llm::load_config(state).await?;
            let existing_has_key = llm::api_key(state).await?.is_some();
            let existing_copilot = state.copilot_tokens().await?.is_some();
            let target_empty =
                existing_cfg.model.is_empty() && !existing_has_key && !existing_copilot;

            if strategy == MergeStrategy::Replace || target_empty {
                let normalized = bundled_llm.config.clone().normalized();
                llm::save_config(state.llm_path(), &normalized)?;
                if let Some(key) = bundled_llm
                    .api_key
                    .as_deref()
                    .map(str::trim)
                    .filter(|k| !k.is_empty())
                {
                    llm::set_api_key(state, key).await?;
                } else if strategy == MergeStrategy::Replace {
                    llm::remove_api_key(state).await?;
                }
                if let Some(copilot) = &bundled_llm.copilot {
                    state
                        .set_copilot_tokens(&CopilotTokens {
                            github_token: copilot.github_token.clone(),
                            copilot_token: copilot.copilot_token.clone(),
                            expires_at: copilot.expires_at,
                            login: copilot.login.clone(),
                        })
                        .await?;
                } else if strategy == MergeStrategy::Replace {
                    state.remove_copilot_tokens().await?;
                }
                report.llm_imported = true;
                state.events().publish(Event {
                    kind: "llm-config-updated",
                    account_id: String::new(),
                    folder_path: String::new(),
                    report: None,
                    new_mails: Vec::new(),
                });
            } else if let Some(copilot) = &bundled_llm.copilot {
                if !existing_copilot {
                    state
                        .set_copilot_tokens(&CopilotTokens {
                            github_token: copilot.github_token.clone(),
                            copilot_token: copilot.copilot_token.clone(),
                            expires_at: copilot.expires_at,
                            login: copilot.login.clone(),
                        })
                        .await?;
                    report.llm_imported = true;
                    state.events().publish(Event {
                        kind: "llm-config-updated",
                        account_id: String::new(),
                        folder_path: String::new(),
                        report: None,
                        new_mails: Vec::new(),
                    });
                }
            }
        }
    }

    // 4. Configuration décision, catégories personnalisées, listes de confiance.
    if scope.decision {
        if let Some(bundled_decision) = &bundle.sections.decision {
            let current = state.decision_config()?;
            let merged = match strategy {
                MergeStrategy::Replace => bundled_decision.config.clone().normalized(),
                MergeStrategy::Merge => merge_decision_config(current, &bundled_decision.config),
            };
            state.save_decision_config(&merged)?;
            let existing_key = state.decision_api_key().await?;
            match (strategy, &bundled_decision.api_key, existing_key) {
                (MergeStrategy::Replace, Some(key), _) if !key.trim().is_empty() => {
                    state.set_decision_api_key(key).await?;
                }
                (MergeStrategy::Replace, _, _) => {
                    state.remove_decision_api_key().await?;
                }
                (MergeStrategy::Merge, Some(key), None) if !key.trim().is_empty() => {
                    state.set_decision_api_key(key).await?;
                }
                _ => {}
            }
            report.decision_imported = true;
            state.events().publish(Event {
                kind: "decision-config-updated",
                account_id: String::new(),
                folder_path: String::new(),
                report: None,
                new_mails: Vec::new(),
            });
        }
    }

    // 5. Sources CalDAV du démon.
    if scope.calendars {
        if let Some(bundled_cal) = &bundle.sections.calendars {
            let mut sources = match strategy {
                MergeStrategy::Replace => {
                    for old in state.calendar_sources()? {
                        if old.account_id.is_none() {
                            let _ = state
                                .secrets()
                                .delete(&calendar_sources::secret_id(&old.id))
                                .await;
                        }
                    }
                    Vec::new()
                }
                MergeStrategy::Merge => state.calendar_sources()?,
            };
            for item in &bundled_cal.sources {
                let exists = sources.iter().any(|known| known.id == item.source.id);
                if exists && strategy == MergeStrategy::Merge {
                    continue;
                }
                if item.source.account_id.is_none() {
                    if let Some(credentials) = &item.credentials {
                        state
                            .secrets()
                            .put(&calendar_sources::secret_id(&item.source.id), credentials)
                            .await?;
                    }
                }
                sources.push(item.source.clone());
                report.calendar_sources_imported += 1;
            }
            state.save_calendar_sources(&sources)?;
            if report.calendar_sources_imported > 0 {
                state.events().publish(Event {
                    kind: "calendars-updated",
                    account_id: String::new(),
                    folder_path: String::new(),
                    report: None,
                    new_mails: Vec::new(),
                });
            }
        }
    }

    // 6. Trousseau PGP (clés publiques + privées).
    if scope.pgp {
        if let Some(bundled_pgp) = &bundle.sections.pgp {
            if strategy == MergeStrategy::Replace {
                state.pgp().clear_all().await?;
            }
            let existing_fps: HashSet<String> = state
                .pgp()
                .keys()?
                .into_iter()
                .map(|k| k.fingerprint.to_ascii_uppercase())
                .collect();
            for key in bundled_pgp {
                let fp_upper = key.fingerprint.to_ascii_uppercase();
                if strategy == MergeStrategy::Merge
                    && existing_fps.contains(&fp_upper)
                    && key.secret.is_none()
                {
                    continue;
                }
                let armored = key.secret.as_deref().unwrap_or(&key.public);
                if !armored.trim().is_empty() {
                    state.pgp().import(armored).await?;
                    report.pgp_keys_imported += 1;
                }
            }
        }
    }

    Ok(report)
}

fn merge_decision_config(mut current: DecisionConfig, incoming: &DecisionConfig) -> DecisionConfig {
    let incoming = incoming.clone().normalized();
    if !current.enabled && incoming.enabled {
        current.enabled = true;
        current.provider = incoming.provider;
        current.protocol = incoming.protocol;
        current.endpoint = incoming.endpoint;
        current.model = incoming.model;
        current.auth_header = incoming.auth_header;
        current.vertex_project = incoming.vertex_project;
        current.vertex_location = incoming.vertex_location;
        current.thresholds = incoming.thresholds;
        current.default_inbox_filter = incoming.default_inbox_filter;
        current.notif_mode = incoming.notif_mode;
        current.pre_send_guard = incoming.pre_send_guard;
        current.totp_popup = incoming.totp_popup;
        current.spam_enabled = incoming.spam_enabled;
        current.recent_mail_count = incoming.recent_mail_count;
        current.preload_body_count = incoming.preload_body_count;
    }
    for cat in incoming.custom_categories {
        if !current.custom_categories.iter().any(|c| c.id == cat.id) {
            current.custom_categories.push(cat);
        }
    }
    for sender in incoming.trusted_senders {
        if !current.trusted_senders.contains(&sender) {
            current.trusted_senders.push(sender);
        }
    }
    for domain in incoming.trusted_domains {
        if !current.trusted_domains.contains(&domain) {
            current.trusted_domains.push(domain);
        }
    }
    for (tag, enabled) in incoming.notif_tags {
        current.notif_tags.entry(tag).or_insert(enabled);
    }
    current.normalized()
}

// Persistance de la configuration planifiée & cliché client local

pub fn load_schedule(path: &Path) -> Result<BackupScheduleConfig, ApiError> {
    match fs::read(path) {
        Ok(bytes) => {
            let config: BackupScheduleConfig = serde_json::from_slice(&bytes).map_err(|error| {
                ApiError::internal(
                    "backup",
                    format!("{} est illisible : {error}", path.display()),
                )
            })?;
            Ok(config.normalized())
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(BackupScheduleConfig::default()),
        Err(error) => Err(ApiError::internal(
            "backup",
            format!("lecture de {} : {error}", path.display()),
        )),
    }
}

pub fn save_schedule(path: &Path, config: &BackupScheduleConfig) -> Result<(), ApiError> {
    let bytes = serde_json::to_vec_pretty(&config.clone().normalized()).map_err(|error| {
        ApiError::internal(
            "backup",
            format!("sérialisation de la planification : {error}"),
        )
    })?;
    private_file::write_private(path, &bytes)
}

pub fn load_client_snapshot(path: &Path) -> Result<Option<ClientBackupData>, ApiError> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes).map(Some).map_err(|error| {
            ApiError::internal(
                "backup",
                format!("cliché client {} illisible : {error}", path.display()),
            )
        }),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(ApiError::internal(
            "backup",
            format!("lecture de {} : {error}", path.display()),
        )),
    }
}

/// Écrit le cliché client local (mode `0600`) en retirant toute clé API LLM
/// afin qu'aucun secret ne soit jamais écrit en clair sur disque.
pub fn save_client_snapshot(path: &Path, mut snapshot: ClientBackupData) -> Result<(), ApiError> {
    if let Some(ref mut llm) = snapshot.llm {
        llm.api_key = None;
    }
    if let Some(prefs) = snapshot.prefs.as_mut().and_then(Value::as_object_mut) {
        if let Some(llm_obj) = prefs.get_mut("llm").and_then(Value::as_object_mut) {
            llm_obj.remove("apiKey");
        }
    }
    let bytes = serde_json::to_vec_pretty(&snapshot).map_err(|error| {
        ApiError::internal("backup", format!("sérialisation cliché client : {error}"))
    })?;
    private_file::write_private(path, &bytes)
}

// Gestion des fichiers d'archives sur disque (liste, lecture, rotation)

pub fn validate_backup_filename(name: &str) -> Result<String, ApiError> {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || !trimmed.ends_with(ARCHIVE_EXTENSION)
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(ApiError::bad_request(
            "backup",
            format!("nom de sauvegarde invalide : « {trimmed} »"),
        ));
    }
    Ok(trimmed.to_string())
}

pub fn list_backup_files(dir: &Path) -> Result<Vec<BackupFileInfo>, ApiError> {
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => {
            return Err(ApiError::internal(
                "backup",
                format!("lecture du dossier {} : {error}", dir.display()),
            ))
        }
    };
    let mut files = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !name.ends_with(ARCHIVE_EXTENSION) {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let created_at = meta
            .modified()
            .ok()
            .map(DateTime::<Utc>::from)
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_default();
        files.push(BackupFileInfo {
            filename: name,
            size_bytes: meta.len(),
            created_at,
        });
    }
    files.sort_by(|left, right| right.filename.cmp(&left.filename));
    Ok(files)
}

pub fn write_scheduled_archive(
    dir: &Path,
    archive_bytes: &[u8],
    retention: usize,
) -> Result<(BackupFileInfo, PathBuf), ApiError> {
    fs::create_dir_all(dir).map_err(|error| {
        ApiError::internal(
            "backup",
            format!("création du dossier {} : {error}", dir.display()),
        )
    })?;
    let stamp = Utc::now().format("%Y%m%d-%H%M%S");
    let mut filename = format!("{AUTO_BACKUP_PREFIX}{stamp}{ARCHIVE_EXTENSION}");
    let mut path = dir.join(&filename);
    let mut suffix = 1u32;
    while path.exists() {
        filename = format!("{AUTO_BACKUP_PREFIX}{stamp}-{suffix}{ARCHIVE_EXTENSION}");
        path = dir.join(&filename);
        suffix += 1;
    }
    private_file::write_private(&path, archive_bytes)?;
    rotate_auto_backups(dir, retention)?;
    let info = BackupFileInfo {
        filename,
        size_bytes: archive_bytes.len() as u64,
        created_at: Utc::now().to_rfc3339(),
    };
    Ok((info, path))
}

pub fn rotate_auto_backups(dir: &Path, retention: usize) -> Result<usize, ApiError> {
    let keep = retention.clamp(MIN_RETENTION, MAX_RETENTION);
    let mut auto_files: Vec<BackupFileInfo> = list_backup_files(dir)?
        .into_iter()
        .filter(|file| file.filename.starts_with(AUTO_BACKUP_PREFIX))
        .collect();
    if auto_files.len() <= keep {
        return Ok(0);
    }
    auto_files.sort_by(|left, right| right.filename.cmp(&left.filename));
    let mut removed = 0;
    for stale in auto_files.into_iter().skip(keep) {
        if fs::remove_file(dir.join(&stale.filename)).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

pub fn is_backup_due(config: &BackupScheduleConfig, now: DateTime<Utc>) -> bool {
    if !config.enabled {
        return false;
    }
    let Some(last_raw) = config.last_run_at.as_deref() else {
        return true;
    };
    let Ok(last) = DateTime::parse_from_rfc3339(last_raw) else {
        return true;
    };
    let elapsed = now.signed_duration_since(last.with_timezone(&Utc));
    elapsed >= chrono::Duration::hours(i64::from(config.interval_hours))
}

/// Exécute une sauvegarde planifiée pour le démon local (en utilisant le cliché
/// client stocké + les données démon).
pub async fn run_local_scheduled_backup(
    state: &AppState,
    client_override: Option<&ClientBackupData>,
) -> Result<(BackupFileInfo, PathBuf), ApiError> {
    let mut config = load_schedule(state.backup_path())?;
    let passphrase = state.backup_passphrase().await?.ok_or_else(|| {
        ApiError::conflict(
            "backup",
            "définis d'abord un mot de passe de sauvegarde automatique dans Réglages → Sauvegarde",
        )
    })?;
    let stored_snapshot = match client_override {
        Some(data) => Some(data.clone()),
        None => load_client_snapshot(state.client_snapshot_path())?,
    };
    let bundle = collect_daemon_bundle(
        state,
        &config.scope,
        BundleSource::Local,
        stored_snapshot.as_ref(),
    )
    .await?;
    let encrypted = tokio::task::spawn_blocking(move || encrypt_bundle(&bundle, &passphrase))
        .await
        .map_err(|error| ApiError::internal("backup", format!("tâche interrompue : {error}")))??;
    let dir = config.resolved_directory(state.data_dir());
    let (info, path) = write_scheduled_archive(&dir, &encrypted, config.retention)?;
    config.last_run_at = Some(info.created_at.clone());
    config.last_error = None;
    save_schedule(state.backup_path(), &config)?;
    Ok((info, path))
}

/// Lance la tâche de fond de sauvegarde automatique du démon local.
pub fn spawn_local_scheduler(state: Arc<AppState>) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(SCHEDULER_TICK);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Premier contrôle différé de 60 s après démarrage pour ne pas ralentir l'ouverture.
        tokio::time::sleep(Duration::from_secs(60)).await;
        loop {
            if let Ok(config) = load_schedule(state.backup_path()) {
                if is_backup_due(&config, Utc::now()) {
                    if let Err(error) = run_local_scheduled_backup(&state, None).await {
                        tracing::warn!(error = %error, "sauvegarde automatique locale échouée");
                        let mut updated = config;
                        updated.last_error = Some(error.message().to_string());
                        let _ = save_schedule(state.backup_path(), &updated);
                    } else {
                        tracing::info!("sauvegarde automatique locale terminée");
                    }
                }
            }
            ticker.tick().await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::decision::CustomCategory;
    use crate::discovery::DiscoveryEndpoints;
    use crate::secrets::SecretBackend;
    use lavande_mail::config::{AccountConfig, AuthConfig, Encryption, Endpoint};
    use lavande_mail::tls::TlsOptions;

    #[test]
    fn raw_client_prefs_cannot_restore_or_export_rspamd() {
        let prefs = serde_json::json!({"decision": {
            "rspamdEnabled": true, "rspamdUrl": "https://example.org", "rspamd_threshold": 42,
            "trustedDomains": ["example.org"], "spamEnabled": true
        }});
        let expected = serde_json::json!({"decision": {
            "trustedDomains": ["example.org"], "spamEnabled": true
        }});
        let sections: BundleSections =
            serde_json::from_value(serde_json::json!({"prefs": prefs})).unwrap();
        assert_eq!(sections.prefs.unwrap(), expected);
        let client = ClientBackupData {
            prefs: Some(prefs),
            ..Default::default()
        };
        assert_eq!(serde_json::to_value(client).unwrap()["prefs"], expected);
    }

    #[test]
    fn decision_backup_ignores_legacy_rspamd_settings_but_keeps_trust() {
        let mut bundle: BundledDecision = serde_json::from_value(serde_json::json!({
            "config": {
                "trusted_domains": ["example.org"],
                "rspamd_enabled": true,
                "rspamd_url": "https://example.org",
                "rspamd_threshold": 42,
                "rspamd_move_to_spam": true,
                "rspamd_phishing_alerts": false,
                "rspamd_learn_on_move": true
            }
        }))
        .unwrap();
        let expected = DecisionConfig {
            trusted_domains: vec!["example.org".to_string()],
            ..Default::default()
        };
        assert_eq!(bundle.config, expected);
        bundle.config.rspamd_enabled = true;
        assert_eq!(
            merge_decision_config(DecisionConfig::default(), &bundle.config),
            expected
        );
        let exported = serde_json::to_value(bundle).unwrap();
        assert!(!exported["config"]
            .as_object()
            .unwrap()
            .keys()
            .any(|key| key.starts_with("rspamd_")));
    }

    const FAST_KDF: KdfParams = KdfParams {
        m_cost: 1024,
        t_cost: 1,
        p_cost: 1,
    };

    fn sample_bundle() -> LavandeBundle {
        LavandeBundle {
            version: BUNDLE_VERSION,
            created_at: "2026-12-08T09:00:00Z".to_string(),
            app_version: "0.9.3".to_string(),
            source_kind: BundleSource::Local,
            source_public_url: Some("http://127.0.0.1:8790".to_string()),
            sections: BundleSections {
                prefs: Some(serde_json::json!({ "mailDensity": "compact" })),
                ..BundleSections::default()
            },
        }
    }

    #[test]
    fn chiffrement_et_dechiffrement_aller_retour() {
        let bundle = sample_bundle();
        let bytes =
            encrypt_bundle_with_kdf(&bundle, "phrase-secrete-robuste", FAST_KDF).expect("chiffre");
        assert_eq!(&bytes[..4], ARCHIVE_MAGIC);

        let decoded = decrypt_bundle(&bytes, "phrase-secrete-robuste").expect("déchiffre");
        assert_eq!(decoded.version, BUNDLE_VERSION);
        assert_eq!(decoded.source_kind, BundleSource::Local);
        assert_eq!(decoded.sections.prefs, bundle.sections.prefs);
    }

    #[test]
    fn mauvais_mot_de_passe_et_en_tete_altere_sont_refuses() {
        let bundle = sample_bundle();
        let mut bytes =
            encrypt_bundle_with_kdf(&bundle, "phrase-secrete-robuste", FAST_KDF).expect("chiffre");
        assert!(decrypt_bundle(&bytes, "mauvais-mot-de-passe").is_err());

        // Altère un octet de l'en-tête couvert par l'AAD.
        bytes[18] ^= 0xFF;
        assert!(decrypt_bundle(&bytes, "phrase-secrete-robuste").is_err());
    }

    #[test]
    fn phrase_secrete_trop_courte_refusee() {
        assert!(encrypt_bundle_with_kdf(&sample_bundle(), "court", FAST_KDF).is_err());
    }

    /// Une bombe gzip est refusée dès le dépassement du plafond de décompression,
    /// sans gonfler la mémoire au-delà.
    #[test]
    fn bombe_gzip_refusee_au_dela_du_plafond() {
        let mut encoder = GzEncoder::new(Vec::new(), Compression::best());
        let chunk = vec![b' '; 1024 * 1024];
        let pieces = (MAX_DECOMPRESSED_BYTES / chunk.len() as u64) + 2;
        for _ in 0..pieces {
            encoder.write_all(&chunk).expect("compression");
        }
        let compressed = encoder.finish().expect("finalisation");

        let archive =
            seal_compressed(&compressed, "phrase-secrete-robuste", FAST_KDF).expect("archive");
        let error = decrypt_bundle(&archive, "phrase-secrete-robuste").expect_err("refus");
        assert!(
            error.message().contains("trop volumineuse"),
            "{}",
            error.message()
        );
    }

    #[test]
    fn validation_nom_de_fichier_bloque_la_traversee() {
        assert!(validate_backup_filename("lavande-auto-20261208-090000.lavande").is_ok());
        for bad in [
            "../secret.lavande",
            "a/b.lavande",
            "fichier.txt",
            "",
            "..lavande",
        ] {
            assert!(validate_backup_filename(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn rotation_garde_uniquement_les_n_plus_recentes() {
        let dir = tempfile::tempdir().expect("tempdir");
        for i in 1..=5 {
            let name = format!("{AUTO_BACKUP_PREFIX}2026120{i}-090000{ARCHIVE_EXTENSION}");
            fs::write(dir.path().join(name), b"test").expect("write");
        }
        // Un fichier manuel ne doit pas être supprimé par la rotation.
        fs::write(dir.path().join("manuel.lavande"), b"manual").expect("write");

        let removed = rotate_auto_backups(dir.path(), 2).expect("rotate");
        assert_eq!(removed, 3);
        let remaining: Vec<String> = list_backup_files(dir.path())
            .expect("list")
            .into_iter()
            .map(|f| f.filename)
            .collect();
        assert!(remaining.contains(&"manuel.lavande".to_string()));
        assert!(remaining.contains(&format!(
            "{AUTO_BACKUP_PREFIX}20261205-090000{ARCHIVE_EXTENSION}"
        )));
        assert!(remaining.contains(&format!(
            "{AUTO_BACKUP_PREFIX}20261204-090000{ARCHIVE_EXTENSION}"
        )));
        assert_eq!(remaining.len(), 3);
    }

    #[tokio::test]
    async fn collecte_et_fusion_entre_deux_instances_et_oauth_reauth() {
        let src_dir = tempfile::tempdir().expect("src");
        let dst_dir = tempfile::tempdir().expect("dst");
        let src = Arc::new(
            AppState::open_with(
                src_dir.path(),
                TlsOptions::default(),
                DiscoveryEndpoints::default(),
                SecretBackend::File,
            )
            .await
            .expect("src state"),
        );
        let dst = Arc::new(
            AppState::open_with(
                dst_dir.path(),
                TlsOptions::default(),
                DiscoveryEndpoints::default(),
                SecretBackend::File,
            )
            .await
            .expect("dst state"),
        );

        let pwd_account = AccountConfig {
            id: "perso".to_string(),
            label: "Perso".to_string(),
            email: "roman@lanro.eu".to_string(),
            username: "roman@lanro.eu".to_string(),
            imap: Endpoint {
                host: "imap.lanro.eu".to_string(),
                port: 993,
                encryption: Encryption::Tls,
            },
            smtp: Endpoint {
                host: "smtp.lanro.eu".to_string(),
                port: 465,
                encryption: Encryption::Tls,
            },
            auth: AuthConfig::Password {
                password: "secret-password".to_string(),
            },
            synced_folders: None,
            ai_folders: None,
        };
        src.add_account(&pwd_account, &[]).await.expect("add src");

        let mut dec = DecisionConfig {
            enabled: true,
            ..DecisionConfig::default()
        };
        dec.custom_categories.push(CustomCategory {
            id: "factures".to_string(),
            name: "Factures".to_string(),
            description: "Factures et reçus".to_string(),
            color: "accent".to_string(),
            exclude_from_priority: true,
            allow_notifications: false,
            cleanup_eligible: false,
            folder: None,
        });
        dec.trusted_domains.push("lanro.eu".to_string());
        src.save_decision_config(&dec).expect("save decision");
        src.set_decision_api_key("dec-key-123")
            .await
            .expect("dec key");

        let bundle =
            collect_daemon_bundle(&src, &BackupScope::default(), BundleSource::Local, None)
                .await
                .expect("collect");

        let report =
            apply_daemon_bundle(&dst, &bundle, &BackupScope::default(), MergeStrategy::Merge)
                .await
                .expect("apply");
        assert_eq!(report.accounts_imported, 1);
        assert_eq!(report.accounts_skipped, 0);
        assert!(report.decision_imported);

        // Vérifie que le secret et la config décision ont bien été transférés.
        let imported = dst.account("perso").await.expect("account");
        assert_eq!(imported.email, "roman@lanro.eu");
        assert_eq!(
            dst.decision_api_key().await.expect("key").as_deref(),
            Some("dec-key-123")
        );
        assert_eq!(
            dst.decision_config().expect("dec").custom_categories.len(),
            1
        );

        // Second passage en mode Merge : le compte existant est ignoré sans doublon.
        let second =
            apply_daemon_bundle(&dst, &bundle, &BackupScope::default(), MergeStrategy::Merge)
                .await
                .expect("second apply");
        assert_eq!(second.accounts_imported, 0);
        assert_eq!(second.accounts_skipped, 1);
    }

    #[test]
    fn google_local_vers_serveur_https_demande_reauth() {
        let bundled = BundledAccount {
            account: StoredAccount {
                id: "gmail".to_string(),
                label: "Gmail".to_string(),
                email: "roman@gmail.com".to_string(),
                username: "roman@gmail.com".to_string(),
                imap: Endpoint {
                    host: "imap.gmail.com".to_string(),
                    port: 993,
                    encryption: Encryption::Tls,
                },
                smtp: Endpoint {
                    host: "smtp.gmail.com".to_string(),
                    port: 465,
                    encryption: Encryption::Tls,
                },
                auth: StoredAuth::OAuth2 {
                    client_id: "desktop-client-id.apps.googleusercontent.com".to_string(),
                    token_endpoint: "https://oauth2.googleapis.com/token".to_string(),
                    client_secret: None,
                    refresh_token: None,
                },
                synced_folders: None,
                ai_folders: None,
                needs_reauth: false,
            },
            secrets: Some(AccountSecrets::OAuth2 {
                client_secret: "desktop-secret".to_string(),
                refresh_token: "rt-123".to_string(),
            }),
            pgp_enabled: true,
        };
        let (needs_reauth, reason, _) = evaluate_target_reauth(
            &bundled,
            BundleSource::Local,
            "https://lavande.int.lanro.eu",
        );
        assert!(needs_reauth);
        assert!(reason.is_some());

        // Microsoft utilise le même client device-flow partout : pas de ré-auth.
        let mut ms = bundled.clone();
        ms.account.auth = StoredAuth::OAuth2 {
            client_id: "9e5f94bc-e8a4-4e73-b8be-63364c29d753".to_string(),
            token_endpoint: "https://login.microsoftonline.com/common/oauth2/v2.0/token"
                .to_string(),
            client_secret: None,
            refresh_token: None,
        };
        let (ms_reauth, _, _) =
            evaluate_target_reauth(&ms, BundleSource::Local, "https://lavande.int.lanro.eu");
        assert!(!ms_reauth);
    }
}
