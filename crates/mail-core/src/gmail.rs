//! Lecture seule des couleurs de libellés Gmail via l'API REST Gmail v1.
//!
//! IMAP n'expose jamais les couleurs des libellés Gmail ; l'API REST
//! `GET /gmail/v1/users/me/labels` (déjà couverte par le scope
//! `https://mail.google.com/`) les fournit avec `color.backgroundColor` et
//! `color.textColor`. Les échecs restent toujours non bloquants pour la synchro.

use std::collections::HashMap;
use std::time::Duration;

use reqwest::StatusCode;
use serde::Deserialize;

use crate::config::{AccountConfig, AuthConfig};
use crate::error::MailError;
use crate::gcal::google_account;
use crate::oauth::OAuth2Provider;
use crate::store::Store;
use crate::utf7::decode_modified_utf7;

const GMAIL_LABELS_URL: &str = "https://gmail.googleapis.com/gmail/v1/users/me/labels";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GmailLabelColor {
    pub name: String,
    pub background_color: String,
    pub text_color: Option<String>,
}

#[derive(Deserialize)]
struct LabelsResponse {
    #[serde(default)]
    labels: Vec<RawLabel>,
}

#[derive(Deserialize)]
struct RawLabel {
    #[serde(default)]
    name: String,
    #[serde(default)]
    color: Option<RawLabelColor>,
}

#[derive(Deserialize)]
struct RawLabelColor {
    #[serde(default, rename = "backgroundColor")]
    background_color: Option<String>,
    #[serde(default, rename = "textColor")]
    text_color: Option<String>,
}

/// `true` lorsque le compte est un compte Gmail connecté en OAuth2 Google.
pub fn is_gmail_account(account: &AccountConfig) -> bool {
    let AuthConfig::OAuth2 { token_endpoint, .. } = &account.auth else {
        return false;
    };
    if !google_account(token_endpoint) {
        return false;
    }
    let host = account.imap.host.trim().to_ascii_lowercase();
    host == "imap.gmail.com"
        || host.ends_with(".gmail.com")
        || host == "imap.googlemail.com"
        || host.ends_with(".googlemail.com")
}

/// Valide une couleur hexadécimale stricte `#rrggbb` (évite toute injection CSS).
pub fn normalize_hex_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.len() == 7
        && trimmed.starts_with('#')
        && trimmed.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
    {
        Some(trimmed.to_ascii_lowercase())
    } else {
        None
    }
}

/// Extrait les libellés colorés valides d'une réponse JSON `users.labels.list`.
pub fn parse_labels_response(body: &[u8]) -> Result<Vec<GmailLabelColor>, MailError> {
    let parsed: LabelsResponse = serde_json::from_slice(body)
        .map_err(|error| MailError::Imap(format!("réponse Gmail labels illisible : {error}")))?;
    let mut out = Vec::new();
    for label in parsed.labels {
        let name = label.name.trim();
        if name.is_empty() {
            continue;
        }
        let Some(color) = label.color else {
            continue;
        };
        let Some(bg) = color
            .background_color
            .as_deref()
            .and_then(normalize_hex_color)
        else {
            continue;
        };
        let fg = color.text_color.as_deref().and_then(normalize_hex_color);
        out.push(GmailLabelColor {
            name: name.to_string(),
            background_color: bg,
            text_color: fg,
        });
    }
    Ok(out)
}

/// Interroge l'API Gmail pour récupérer les couleurs des libellés du compte.
pub async fn fetch_label_colors(
    account: &AccountConfig,
) -> Result<Vec<GmailLabelColor>, MailError> {
    fetch_label_colors_from(account, GMAIL_LABELS_URL).await
}

async fn fetch_label_colors_from(
    account: &AccountConfig,
    url: &str,
) -> Result<Vec<GmailLabelColor>, MailError> {
    let AuthConfig::OAuth2 {
        client_id,
        client_secret,
        refresh_token,
        token_endpoint,
    } = &account.auth
    else {
        return Ok(Vec::new());
    };
    let mut provider = OAuth2Provider::new(
        client_id.clone(),
        client_secret.clone(),
        refresh_token.clone(),
        token_endpoint.clone(),
    );
    let access_token = provider.access_token().await?;
    let http = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .user_agent(concat!("Lavande/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|error| MailError::Imap(format!("client HTTP Gmail : {error}")))?;
    let response = http
        .get(url)
        .bearer_auth(&access_token)
        .send()
        .await
        .map_err(|error| MailError::Imap(format!("requête Gmail labels : {error}")))?;
    let status = response.status();
    if status != StatusCode::OK {
        return Err(MailError::Imap(format!("Gmail labels a répondu {status}")));
    }
    let body = response
        .bytes()
        .await
        .map_err(|error| MailError::Imap(format!("lecture réponse Gmail labels : {error}")))?;
    if body.len() > MAX_RESPONSE_BYTES {
        return Err(MailError::Imap(
            "réponse Gmail labels trop volumineuse".to_string(),
        ));
    }
    parse_labels_response(&body)
}

/// Associe les couleurs Gmail aux chemins IMAP du compte (en tenant compte du
/// codage IMAP Modified UTF-7) puis met à jour le store local.
pub fn match_folder_colors(
    folder_paths: &[String],
    labels: &[GmailLabelColor],
) -> HashMap<String, (String, Option<String>)> {
    let mut exact: HashMap<&str, (&str, Option<&str>)> = HashMap::new();
    let mut lower: HashMap<String, (&str, Option<&str>)> = HashMap::new();
    for label in labels {
        let entry = (label.background_color.as_str(), label.text_color.as_deref());
        exact.insert(label.name.as_str(), entry);
        lower.insert(label.name.to_lowercase(), entry);
    }
    let mut matched = HashMap::new();
    for path in folder_paths {
        let decoded = decode_modified_utf7(path);
        let hit = exact
            .get(decoded.as_str())
            .or_else(|| lower.get(&decoded.to_lowercase()));
        if let Some((bg, fg)) = hit {
            matched.insert(path.clone(), ((*bg).to_string(), fg.map(str::to_string)));
        }
    }
    matched
}

/// Synchronise les couleurs des libellés Gmail dans la table `folders` locale.
/// Ne fait rien sur les comptes non-Gmail.
pub async fn sync_label_colors(store: &Store, account: &AccountConfig) -> Result<usize, MailError> {
    if !is_gmail_account(account) {
        return Ok(0);
    }
    let labels = fetch_label_colors(account).await?;
    let folders = store.list_folders(&account.id)?;
    let paths: Vec<String> = folders.into_iter().map(|folder| folder.path).collect();
    let matched = match_folder_colors(&paths, &labels);
    store.set_folder_colors(&account.id, &matched)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::{Encryption, Endpoint};

    fn gmail_account(host: &str) -> AccountConfig {
        AccountConfig {
            id: "gmail".to_string(),
            label: "Gmail".to_string(),
            email: "roman@gmail.com".to_string(),
            username: "roman@gmail.com".to_string(),
            imap: Endpoint {
                host: host.to_string(),
                port: 993,
                encryption: Encryption::Tls,
            },
            smtp: Endpoint {
                host: "smtp.gmail.com".to_string(),
                port: 465,
                encryption: Encryption::Tls,
            },
            auth: AuthConfig::OAuth2 {
                client_id: "id".to_string(),
                client_secret: "secret".to_string(),
                refresh_token: "refresh".to_string(),
                token_endpoint: "https://oauth2.googleapis.com/token".to_string(),
            },
            synced_folders: None,
            ai_folders: None,
        }
    }

    #[test]
    fn detects_gmail_oauth_accounts_only() {
        assert!(is_gmail_account(&gmail_account("imap.gmail.com")));
        assert!(is_gmail_account(&gmail_account("imap.googlemail.com")));
        assert!(!is_gmail_account(&gmail_account("imap.ovh.net")));
    }

    #[test]
    fn validates_strict_hex_colors() {
        assert_eq!(normalize_hex_color("#FB4C2F"), Some("#fb4c2f".to_string()));
        assert_eq!(
            normalize_hex_color(" #16a765 "),
            Some("#16a765".to_string())
        );
        assert_eq!(normalize_hex_color("#fff"), None);
        assert_eq!(normalize_hex_color("red"), None);
        assert_eq!(normalize_hex_color("#12345g"), None);
    }

    #[test]
    fn parses_gmail_labels_and_matches_utf7_paths() {
        let json = r##"{
            "labels": [
                {"id": "INBOX", "name": "INBOX", "type": "system"},
                {"id": "Label_1", "name": "Factures", "type": "user", "color": {"backgroundColor": "#FB4C2F", "textColor": "#FFFFFF"}},
                {"id": "Label_2", "name": "Été/Vacances", "type": "user", "color": {"backgroundColor": "#16a765", "textColor": "#ffffff"}},
                {"id": "Label_3", "name": "Invalide", "type": "user", "color": {"backgroundColor": "url(bad)"}}
            ]
        }"##
        .as_bytes();
        let labels = parse_labels_response(json).expect("json valide");
        assert_eq!(labels.len(), 2);

        let paths = vec![
            "INBOX".to_string(),
            "Factures".to_string(),
            "&AMk-t&AOk-/Vacances".to_string(),
        ];
        let matched = match_folder_colors(&paths, &labels);
        assert_eq!(matched.len(), 2);
        assert_eq!(
            matched.get("Factures"),
            Some(&("#fb4c2f".to_string(), Some("#ffffff".to_string())))
        );
        assert_eq!(
            matched.get("&AMk-t&AOk-/Vacances"),
            Some(&("#16a765".to_string(), Some("#ffffff".to_string())))
        );
    }
}
