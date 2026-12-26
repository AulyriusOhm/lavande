//! SDK 2 : vérification hors ligne des catalogues et paquets signés.

mod json;
#[cfg(test)]
mod tests;

use std::collections::HashSet;

use base64::{engine::general_purpose::STANDARD, Engine};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::Capability;
use crate::error::ApiError;

const MAX_ENVELOPE: usize = 1024 * 1024;
const MAX_WASM: usize = 128 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Metadata {
    pub id: String,
    pub name: String,
    pub author: String,
    pub version: String,
    pub description: String,
    pub category: String,
    pub sdk: u32,
    /// Seul `true` propose un onglet principal au choix de l’utilisateur.
    #[serde(
        default,
        deserialize_with = "json::main_tab",
        skip_serializing_if = "Option::is_none"
    )]
    pub main_tab: Option<bool>,
    #[serde(deserialize_with = "json::permissions")]
    pub permissions: Vec<Capability>,
    #[serde(deserialize_with = "json::object")]
    pub panel: Panel,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Panel {
    Template {
        label: String,
        button: String,
        template: String,
    },
    Wasm {
        label: String,
        button: String,
    },
    Rspamd {},
    Aliases {
        info_path: String,
        aliases_path: String,
        active_path: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Item {
    #[serde(deserialize_with = "json::object")]
    pub manifest: Metadata,
    pub sha256: String,
}

#[derive(Debug)]
pub(super) struct Index {
    pub name: String,
    pub packages: Vec<Item>,
}

#[derive(Debug)]
pub(super) struct Package {
    pub manifest: Metadata,
    pub wasm: Option<Vec<u8>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    public_key: String,
    payload: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IndexDocument {
    format: String,
    name: String,
    #[serde(deserialize_with = "json::packages")]
    packages: Vec<Item>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PackageDocument {
    format: String,
    #[serde(deserialize_with = "json::object")]
    manifest: Metadata,
    #[serde(default, deserialize_with = "json::wasm")]
    wasm: Option<Vec<u8>>,
}

fn invalid(message: &'static str) -> ApiError {
    ApiError::bad_request("extension", message)
}

fn verify<T: DeserializeOwned>(
    raw: &[u8],
    expected_key: Option<&str>,
) -> Result<(String, T), ApiError> {
    if raw.len() > MAX_ENVELOPE {
        return Err(invalid("Enveloppe d’extension trop volumineuse."));
    }
    let envelope: Envelope = json::parse(raw)?;
    if expected_key.is_some_and(|key| key != envelope.public_key) {
        return Err(invalid("Clé de signature différente de la clé attendue."));
    }
    let mut key = [0; 32];
    let mut signature = [0; 64];
    if STANDARD.decode_slice(&envelope.public_key, &mut key) != Ok(key.len())
        || STANDARD.decode_slice(&envelope.signature, &mut signature) != Ok(signature.len())
    {
        return Err(invalid("Clé ou signature Ed25519 invalide."));
    }
    let payload = STANDARD
        .decode(envelope.payload)
        .map_err(|_| invalid("Contenu signé en base64 invalide."))?;
    // La signature porte sur les octets d’origine, sans resérialisation JSON.
    UnparsedPublicKey::new(&ED25519, key)
        .verify(&payload, &signature)
        .map_err(|_| invalid("Signature d’extension invalide."))?;
    Ok((envelope.public_key, json::parse(&payload)?))
}

pub(super) fn verify_index(
    raw: &[u8],
    expected_key: Option<&str>,
) -> Result<(String, Index), ApiError> {
    let (key, doc) = verify::<IndexDocument>(raw, expected_key)?;
    if doc.format != "lavande-store/2" || !text(&doc.name, 80) {
        return Err(invalid("Catalogue d’extensions invalide."));
    }
    let mut ids = HashSet::new();
    for item in &doc.packages {
        item.manifest.validate()?;
        if !ids.insert(&item.manifest.id) {
            return Err(invalid("Identifiant dupliqué dans le catalogue."));
        }
        if item.sha256.len() != 64
            || !item
                .sha256
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            return Err(invalid("Empreinte SHA-256 de paquet invalide."));
        }
    }
    Ok((
        key,
        Index {
            name: doc.name,
            packages: doc.packages,
        },
    ))
}

pub(super) fn verify_package(
    raw: &[u8],
    expected_key: Option<&str>,
) -> Result<(String, Package), ApiError> {
    let (key, doc) = verify::<PackageDocument>(raw, expected_key)?;
    if doc.format != "lavande-ext/2" {
        return Err(invalid("Format de paquet incompatible."));
    }
    doc.manifest.validate()?;
    if matches!(doc.manifest.panel, Panel::Wasm { .. }) != doc.wasm.is_some() {
        return Err(invalid("Module WebAssembly manquant ou inattendu."));
    }
    Ok((
        key,
        Package {
            manifest: doc.manifest,
            wasm: doc.wasm,
        },
    ))
}

pub(super) fn sha256(raw: &[u8]) -> String {
    format!("{:x}", Sha256::digest(raw))
}

fn version(value: &str) -> Option<[u64; 3]> {
    let mut parts = value.split('.');
    let mut numbers = [0; 3];
    for number in &mut numbers {
        let part = parts.next()?;
        if (part.len() > 1 && part.starts_with('0')) || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        *number = part.parse().ok()?;
    }
    parts.next().is_none().then_some(numbers)
}

pub(super) fn newer(candidate: &str, current: &str) -> bool {
    matches!((version(candidate), version(current)), (Some(a), Some(b)) if a > b)
}

fn text(value: &str, max: usize) -> bool {
    !value.trim().is_empty() && value.chars().count() <= max && !value.contains(char::is_control)
}

fn endpoint(path: &str, suffix: &str) -> bool {
    path.len() <= 128
        && path.starts_with("/api/")
        && path.ends_with(suffix)
        && !path.contains("//")
        && path
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'/' | b'-'))
}

impl Metadata {
    fn validate(&self) -> Result<(), ApiError> {
        if self.sdk != 2
            || self.id.len() > 48
            || !self.id.starts_with(|c: char| c.is_ascii_lowercase())
            || !self
                .id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || self.id == "greeting"
            || (self.id == "rspamd") != matches!(self.panel, Panel::Rspamd {})
            || self.id.starts_with("lavande-")
            || version(&self.version).is_none()
            || !text(&self.name, 80)
            || !text(&self.author, 80)
            || !text(&self.description, 300)
            || !text(&self.category, 40)
        {
            return Err(invalid("Manifeste d’extension invalide ou incompatible."));
        }
        let valid = match &self.panel {
            Panel::Template {
                label,
                button,
                template,
            } => {
                self.local_panel(label, button)
                    && text(template, 500)
                    && !template.contains('<')
                    && template.matches("{input}").count() == 1
            }
            Panel::Wasm { label, button } => self.local_panel(label, button),
            Panel::Rspamd {} => {
                self.permissions
                    == [
                        Capability::MailScan,
                        Capability::SpamMove,
                        Capability::SpamLearn,
                    ]
            }
            Panel::Aliases {
                info_path,
                aliases_path,
                active_path,
            } => {
                self.permissions
                    == [
                        Capability::Credentials,
                        Capability::Network,
                        Capability::RemoteWrite,
                    ]
                    && endpoint(info_path, "/info")
                    && endpoint(aliases_path, "/aliases")
                    && endpoint(active_path, "/active-aliases")
            }
        };
        if !valid {
            return Err(invalid("Panneau ou permissions d’extension invalides."));
        }
        Ok(())
    }

    fn local_panel(&self, label: &str, button: &str) -> bool {
        self.permissions.is_empty()
            && text(label, 80)
            && text(button, 80)
            && !label.contains('<')
            && !button.contains('<')
    }
}
