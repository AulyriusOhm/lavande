//! OpenPGP keyring of the daemon: the public keys live in `pgp-keys.json`
//! (`0600`, no secret material), the private keys in the secret store, one
//! entry per fingerprint (`pgp:<EMPREINTE>`).

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, Utc};
use lavande_mail::pgp::{self, PgpKey, PgpKeyInfo, PgpKeyring};
use serde::{Deserialize, Serialize};

use crate::error::ApiError;
use crate::private_file;
use crate::secrets::{AccountSecrets, Secrets};

pub const KEYRING_FILE: &str = "pgp-keys.json";
const SECRET_PREFIX: &str = "pgp:";

#[derive(Clone, Debug, Serialize, Deserialize)]
struct StoredKey {
    public: String,
    #[serde(default)]
    has_secret: bool,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct KeyFile {
    #[serde(default)]
    keys: Vec<StoredKey>,
}

#[derive(Clone)]
pub struct PgpStore {
    path: PathBuf,
    secrets: Secrets,
    /// Sérialise les modifications du trousseau (lecture → écriture).
    lock: Arc<tokio::sync::Mutex<()>>,
}

impl PgpStore {
    pub fn open(data_dir: impl AsRef<Path>, secrets: Secrets) -> Self {
        Self {
            path: data_dir.as_ref().join(KEYRING_FILE),
            secrets,
            lock: Arc::new(tokio::sync::Mutex::new(())),
        }
    }

    /// Public keys only: what listing and encryption need.
    pub fn public_keyring(&self) -> Result<PgpKeyring, ApiError> {
        let mut keyring = PgpKeyring::new();
        for key in self.load()?.keys {
            keyring.insert_armored(&key.public).map_err(key_error)?;
        }
        Ok(keyring)
    }

    /// All keys remain available for decryption and verification of older messages.
    pub async fn keyring(&self) -> Result<PgpKeyring, ApiError> {
        self.load_keyring(None, true).await
    }

    /// Encryption alone must not read the private keys or implicitly sign.
    pub async fn outgoing_keyring(&self, sign: bool) -> Result<PgpKeyring, ApiError> {
        self.load_keyring(Some(Utc::now()), sign).await
    }

    async fn load_keyring(
        &self,
        sending_at: Option<DateTime<Utc>>,
        include_secrets: bool,
    ) -> Result<PgpKeyring, ApiError> {
        let mut keyring = PgpKeyring::new();
        for key in self.load()?.keys {
            let public = PgpKey::parse(&key.public).map_err(key_error)?;
            if sending_at.is_some_and(|at| !public.usable_for_sending_at(at)) {
                continue;
            }
            if include_secrets && key.has_secret {
                if let Some(AccountSecrets::Pgp { secret_key }) =
                    self.secrets.get(&secret_id(&public.fingerprint())).await?
                {
                    let secret = PgpKey::parse(&secret_key).map_err(key_error)?;
                    if sending_at.is_none_or(|at| secret.usable_for_sending_at(at)) {
                        keyring.insert(secret);
                        continue;
                    }
                }
            }
            keyring.insert(public);
        }
        Ok(keyring)
    }

    /// Metadata of every key, with the secret flag as the keyring file stored
    /// it: the public key alone can never tell.
    pub fn keys(&self) -> Result<Vec<PgpKeyInfo>, ApiError> {
        let mut infos = Vec::new();
        for stored in self.load()?.keys {
            let mut info = PgpKey::parse(&stored.public).map_err(key_error)?.info();
            info.has_secret = stored.has_secret;
            infos.push(info);
        }
        // Match the send path: first usable secret for an address, in keyring order.
        Ok(infos)
    }

    /// Generates a key pair; the private half goes to the secret store and the
    /// public half to the keyring. Returns the metadata and the public key.
    pub async fn generate(
        &self,
        name: &str,
        email: &str,
    ) -> Result<(PgpKeyInfo, String), ApiError> {
        let email = email.trim();
        if !email.contains('@') || email.contains(char::is_whitespace) {
            return Err(ApiError::bad_request(
                "config",
                format!("adresse invalide : « {email} »"),
            ));
        }
        let key = pgp::generate_key(name, email).map_err(key_error)?;
        let public = key.public_armored().map_err(key_error)?;
        let secret = key
            .secret()
            .ok_or_else(|| ApiError::internal("config", "clé générée sans partie privée"))?
            .to_armored_string(Default::default())
            .map_err(armored_error)?;
        let info = self.store(&key, &public, &secret).await?;
        Ok((info, public))
    }

    pub async fn import(&self, armored: &str) -> Result<PgpKeyInfo, ApiError> {
        if armored.trim().is_empty() {
            return Err(ApiError::bad_request("config", "clé PGP vide"));
        }
        let key = PgpKey::parse(armored).map_err(key_error)?;
        let public = key.public_armored().map_err(key_error)?;
        let secret = key
            .secret()
            .map(|secret| {
                secret
                    .to_armored_string(Default::default())
                    .map_err(armored_error)
            })
            .transpose()?;
        self.store(&key, &public, secret.as_deref().unwrap_or_default())
            .await
    }

    /// The public half of one key, armored: never the private one.
    pub fn export(&self, fingerprint: &str) -> Result<String, ApiError> {
        self.public_keyring()?
            .find(fingerprint)
            .ok_or_else(|| unknown(fingerprint))?
            .public_armored()
            .map_err(key_error)
    }

    /// Exports every key (public + optional armored secret) strictly for
    /// password-encrypted backups and authenticated local→server migrations.
    pub async fn export_all_for_backup(
        &self,
    ) -> Result<Vec<(String, String, String, Option<String>)>, ApiError> {
        let mut out = Vec::new();
        for stored in self.load()?.keys {
            let parsed = PgpKey::parse(&stored.public).map_err(key_error)?;
            let info = parsed.info();
            let secret = if stored.has_secret {
                match self.secrets.get(&secret_id(&info.fingerprint)).await? {
                    Some(AccountSecrets::Pgp { secret_key }) if !secret_key.trim().is_empty() => {
                        Some(secret_key)
                    }
                    _ => None,
                }
            } else {
                None
            };
            out.push((info.fingerprint, info.user_id, stored.public, secret));
        }
        Ok(out)
    }

    /// Clears the entire keyring (public entries and stored private keys), used
    /// when a backup restore runs in `replace` mode.
    pub async fn clear_all(&self) -> Result<(), ApiError> {
        let _guard = self.lock.lock().await;
        let existing = self.load()?;
        for stored in &existing.keys {
            if stored.has_secret {
                if let Ok(fp) = fingerprint_of(&stored.public) {
                    let _ = self.secrets.delete(&secret_id(&fp)).await;
                }
            }
        }
        self.save(&KeyFile::default())
    }

    pub async fn delete(&self, fingerprint: &str) -> Result<(), ApiError> {
        let _guard = self.lock.lock().await;
        let mut file = self.load()?;
        let index = file
            .keys
            .iter()
            .position(|key| {
                fingerprint_of(&key.public)
                    .is_ok_and(|known| known.eq_ignore_ascii_case(fingerprint))
            })
            .ok_or_else(|| unknown(fingerprint))?;
        let removed = file.keys.remove(index);
        self.save(&file)?;
        if removed.has_secret {
            self.secrets
                .delete(&secret_id(&fingerprint_of(&removed.public)?))
                .await?;
        }
        Ok(())
    }

    /// Writes the private half (when there is one) then the public entry.
    async fn store(
        &self,
        key: &PgpKey,
        public: &str,
        secret: &str,
    ) -> Result<PgpKeyInfo, ApiError> {
        let _guard = self.lock.lock().await;
        let fingerprint = key.fingerprint();
        if !secret.is_empty() {
            self.secrets
                .put(
                    &secret_id(&fingerprint),
                    &AccountSecrets::Pgp {
                        secret_key: secret.to_string(),
                    },
                )
                .await?;
        }
        let mut file = self.load()?;
        let existing = file
            .keys
            .iter_mut()
            .find(|known| fingerprint_of(&known.public).is_ok_and(|known| known == fingerprint));
        // importing the public half of a key we already hold keeps the secret.
        let has_secret =
            !secret.is_empty() || existing.as_ref().is_some_and(|known| known.has_secret);
        let stored = StoredKey {
            public: public.to_string(),
            has_secret,
        };
        match existing {
            Some(known) => *known = stored,
            None => file.keys.push(stored),
        }
        self.save(&file)?;
        let mut info = key.info();
        info.has_secret = has_secret;
        Ok(info)
    }

    fn load(&self) -> Result<KeyFile, ApiError> {
        match fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes).map_err(|error| {
                ApiError::internal(
                    "config",
                    format!("{} est illisible : {error}", self.path.display()),
                )
            }),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(KeyFile::default()),
            Err(error) => Err(ApiError::internal(
                "config",
                format!("lecture de {} : {error}", self.path.display()),
            )),
        }
    }

    fn save(&self, file: &KeyFile) -> Result<(), ApiError> {
        let bytes = serde_json::to_vec_pretty(file).map_err(|error| {
            ApiError::internal(
                "config",
                format!("sérialisation du trousseau PGP : {error}"),
            )
        })?;
        private_file::write_private(&self.path, &bytes)
    }
}

fn fingerprint_of(public: &str) -> Result<String, ApiError> {
    PgpKey::parse(public)
        .map(|key| key.fingerprint())
        .map_err(key_error)
}

fn secret_id(fingerprint: &str) -> String {
    format!("{SECRET_PREFIX}{fingerprint}")
}

fn key_error(error: lavande_mail::MailError) -> ApiError {
    use lavande_mail::MailError;
    let message = match error {
        MailError::Mime(message) | MailError::Config(message) => message,
        other => other.to_string(),
    };
    ApiError::bad_request("config", message)
}

fn armored_error(error: impl std::fmt::Display) -> ApiError {
    ApiError::bad_request("config", format!("clé PGP illisible : {error}"))
}

fn unknown(fingerprint: &str) -> ApiError {
    ApiError::not_found(format!("clé PGP « {fingerprint} » inconnue"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::secrets::SecretBackend;

    #[tokio::test]
    async fn rotation_skips_expired_keys_for_sending_but_not_for_reading() {
        let dir = tempfile::tempdir().unwrap();
        let secrets = Secrets::open(SecretBackend::File, dir.path())
            .await
            .unwrap();
        let store = PgpStore::open(dir.path(), secrets);
        let address = "alice@example.org";
        let first =
            pgp::generate_key_with_lifetime("Z", address, std::time::Duration::from_secs(3600))
                .unwrap();
        let armored = first
            .secret()
            .unwrap()
            .to_armored_string(Default::default())
            .unwrap();
        store.import(&armored).await.unwrap();
        let (second, _) = store.generate("A", address).await.unwrap();
        assert_eq!(store.keys().unwrap()[0].fingerprint, first.fingerprint());
        let later = Utc::now() + chrono::Duration::days(1);
        let outgoing = store.load_keyring(Some(later), true).await.unwrap();
        assert!(outgoing.secret_for(address).is_some());
        assert_eq!(outgoing.keys().len(), 1);
        assert_eq!(outgoing.keys()[0].fingerprint(), second.fingerprint);
        assert_eq!(store.keyring().await.unwrap().secrets().len(), 2);
    }

    #[tokio::test]
    async fn encryption_only_does_not_supply_a_signer() {
        let dir = tempfile::tempdir().unwrap();
        let secrets = Secrets::open(SecretBackend::File, dir.path())
            .await
            .unwrap();
        let store = PgpStore::open(dir.path(), secrets);
        let address = "alice@example.org";
        store.generate("Alice", address).await.unwrap();
        let encryption = store.outgoing_keyring(false).await.unwrap();
        assert!(encryption.public_for(address).is_some());
        assert!(encryption.secret_for(address).is_none());
        let signing = store.outgoing_keyring(true).await.unwrap();
        assert!(signing.secret_for(address).is_some());
    }

    /// Les imports concurrents ne se marchent pas dessus : chaque clé publique
    /// arrive dans le trousseau (lecture → écriture sérialisées).
    #[tokio::test(flavor = "multi_thread", worker_threads = 4)]
    async fn concurrent_imports_keep_every_key() {
        let dir = tempfile::tempdir().expect("tempdir");
        let secrets = Secrets::open(SecretBackend::File, dir.path())
            .await
            .expect("secrets");
        let store = PgpStore::open(dir.path(), secrets);

        let mut tasks = Vec::new();
        for index in 0..8 {
            let public = lavande_mail::pgp::generate_key(
                "Camille",
                &format!("camille-{index}@studio-lilas.fr"),
            )
            .expect("génération")
            .public_armored()
            .expect("clé publique");
            let store = store.clone();
            tasks.push(tokio::spawn(async move {
                store.import(&public).await.expect("import");
            }));
        }
        for task in tasks {
            task.await.expect("jointure");
        }
        assert_eq!(store.keys().expect("trousseau").len(), 8);
    }
}
