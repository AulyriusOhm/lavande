//! Lecture seule des couleurs de libellés Gmail via l'API REST Gmail v1.
//!
//! IMAP n'expose jamais les couleurs des libellés Gmail ; l'API REST
//! `users.labels.list` ne garantit pas `color`. Seul `users.labels.get`
//! confirme qu'un libellé utilisateur n'a plus de couleur.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use reqwest::{Client, StatusCode, Url};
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
const REFRESH_INTERVAL: Duration = Duration::from_secs(120);
const MAX_DETAILS: usize = 24;
const DETAIL_INTERVAL: Duration = Duration::from_millis(100);
const DETAIL_BUDGET: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GmailLabelColor {
    pub name: String,
    pub background_color: String,
    pub text_color: Option<String>,
}

#[derive(Deserialize)]
struct LabelsResponse {
    labels: Vec<RawLabel>,
}

#[derive(Deserialize)]
struct RawLabel {
    #[serde(default)]
    id: String,
    name: String,
    #[serde(default, rename = "type")]
    kind: String,
    color: Option<RawLabelColor>,
}

impl RawLabel {
    fn valid_color(&self) -> Option<GmailLabelColor> {
        let color = self.color.as_ref()?;
        let name = self.name.trim();
        if name.is_empty() {
            return None;
        }
        Some(GmailLabelColor {
            name: name.to_string(),
            background_color: normalize_hex_color(color.background_color.as_deref()?)?,
            text_color: color.text_color.as_deref().and_then(normalize_hex_color),
        })
    }
}

#[derive(Default)]
struct LabelSnapshot {
    colors: Vec<GmailLabelColor>,
    unresolved: HashSet<String>,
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
    Ok(parse_list(body)?
        .iter()
        .filter_map(RawLabel::valid_color)
        .collect())
}

fn parse_list(body: &[u8]) -> Result<Vec<RawLabel>, MailError> {
    let parsed: LabelsResponse = serde_json::from_slice(body)
        .map_err(|error| MailError::Imap(format!("réponse Gmail labels illisible : {error}")))?;
    Ok(parsed.labels)
}

/// Interroge l'API Gmail pour récupérer les couleurs des libellés du compte.
pub async fn fetch_label_colors(
    account: &AccountConfig,
) -> Result<Vec<GmailLabelColor>, MailError> {
    if !is_gmail_account(account) {
        return Ok(Vec::new());
    }
    let mut cursor = 0;
    Ok(
        fetch_label_colors_from(account, GMAIL_LABELS_URL, None, &mut cursor)
            .await?
            .colors,
    )
}

async fn fetch_label_colors_from(
    account: &AccountConfig,
    url: &str,
    folders: Option<&HashSet<String>>,
    cursor: &mut usize,
) -> Result<LabelSnapshot, MailError> {
    let AuthConfig::OAuth2 {
        client_id,
        client_secret,
        refresh_token,
        token_endpoint,
    } = &account.auth
    else {
        return Ok(LabelSnapshot::default());
    };
    let mut provider = OAuth2Provider::new(
        client_id.clone(),
        client_secret.clone(),
        refresh_token.clone(),
        token_endpoint.clone(),
    );
    let access_token = provider.access_token().await?;
    let http = Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(REQUEST_TIMEOUT)
        .user_agent(concat!("Lavande/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|error| MailError::Imap(format!("client HTTP Gmail : {error}")))?;
    let url = Url::parse(url).map_err(|error| MailError::Imap(error.to_string()))?;
    let response = http
        .get(url.clone())
        .bearer_auth(&access_token)
        .send()
        .await
        .map_err(|error| MailError::Imap(format!("requête Gmail labels : {error}")))?;
    let labels = parse_list(&read_body(response).await?)?;
    let (mut snapshot, mut pending) = LabelSnapshot::from_list(labels, folders)?;
    if pending.is_empty() {
        return Ok(snapshot);
    }
    // Reprendre après le dernier essai, y compris si le budget a expiré.
    let count = pending.len();
    pending.rotate_left(*cursor % count);
    let details = async {
        for (index, label) in pending.iter().take(MAX_DETAILS).enumerate() {
            if index > 0 {
                tokio::time::sleep(DETAIL_INTERVAL).await;
            }
            *cursor = (*cursor + 1) % count;
            let mut detail_url = url.clone();
            detail_url
                .path_segments_mut()
                .expect("URL HTTP Gmail")
                .push(&label.id);
            let Ok(response) = http.get(detail_url).bearer_auth(&access_token).send().await else {
                break;
            };
            if matches!(
                response.status(),
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN | StatusCode::TOO_MANY_REQUESTS
            ) {
                break;
            }
            let Ok(body) = read_body(response).await else {
                continue;
            };
            if let Ok(detail) = serde_json::from_slice::<RawLabel>(&body) {
                snapshot.apply_detail(label, detail);
            }
        }
    };
    if tokio::time::timeout(DETAIL_BUDGET, details).await.is_err() {
        tracing::debug!("budget de lecture des libellés Gmail épuisé");
    }
    Ok(snapshot)
}

impl LabelSnapshot {
    fn from_list(
        labels: Vec<RawLabel>,
        folders: Option<&HashSet<String>>,
    ) -> Result<(Self, Vec<RawLabel>), MailError> {
        let mut snapshot = Self::default();
        let mut pending = Vec::new();
        for label in labels {
            let name = label.name.trim().to_lowercase();
            if name.is_empty() {
                return Err(MailError::Imap("libellé Gmail sans nom".to_string()));
            }
            if folders.is_some_and(|paths| !paths.contains(&name)) {
                continue;
            }
            if let Some(color) = label.valid_color() {
                snapshot.colors.push(color);
            } else if label.kind != "system" {
                snapshot.unresolved.insert(name);
                if label.kind == "user" && !matches!(label.id.trim(), "" | "." | "..") {
                    pending.push(label);
                }
            }
        }
        pending.sort_unstable_by(|a, b| a.id.cmp(&b.id));
        pending.dedup_by(|a, b| a.id == b.id);
        Ok((snapshot, pending))
    }

    fn apply_detail(&mut self, label: &RawLabel, detail: RawLabel) {
        if detail.id != label.id || detail.name != label.name || detail.kind != "user" {
            return;
        }
        if let Some(color) = detail.valid_color() {
            self.colors.push(color);
        } else if detail.color.is_some() {
            return; // Une couleur invalide n'est pas un retrait volontaire.
        }
        self.unresolved.remove(&label.name.trim().to_lowercase());
    }
}

async fn read_body(mut response: reqwest::Response) -> Result<Vec<u8>, MailError> {
    let status = response.status();
    if status != StatusCode::OK {
        return Err(MailError::Imap(format!("Gmail labels a répondu {status}")));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| MailError::Imap(format!("lecture réponse Gmail labels : {error}")))?
    {
        if body.len() + chunk.len() > MAX_RESPONSE_BYTES {
            return Err(MailError::Imap(
                "réponse Gmail labels trop volumineuse".to_string(),
            ));
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

/// Associe les couleurs Gmail aux chemins IMAP du compte (Modified UTF-7).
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

#[derive(Default)]
struct Refresh {
    started: Option<Instant>,
    cursor: usize,
}

#[derive(Default)]
pub(crate) struct Refreshes(Mutex<HashMap<String, Arc<tokio::sync::Mutex<Refresh>>>>);

impl Refreshes {
    fn for_account(&self, id: &str) -> Arc<tokio::sync::Mutex<Refresh>> {
        self.0
            .lock()
            .expect("verrou des couleurs Gmail")
            .entry(id.to_string())
            .or_default()
            .clone()
    }
}

/// Renvoie `true` uniquement après un changement effectif, retrait compris.
/// Les synchronisations concurrentes ou trop rapprochées ne font rien.
pub async fn sync_label_colors_if_changed(
    store: &Store,
    account: &AccountConfig,
) -> Result<bool, MailError> {
    if !is_gmail_account(account) {
        return Ok(false);
    }
    let refresh = store.gmail_refreshes.for_account(&account.id);
    let Ok(mut state) = refresh.try_lock() else {
        return Ok(false);
    };
    if state
        .started
        .is_some_and(|t| t.elapsed() < REFRESH_INTERVAL)
    {
        return Ok(false);
    }
    state.started = Some(Instant::now());
    sync_label_colors_from(store, account, GMAIL_LABELS_URL, &mut state.cursor).await
}

async fn sync_label_colors_from(
    store: &Store,
    account: &AccountConfig,
    url: &str,
    cursor: &mut usize,
) -> Result<bool, MailError> {
    let folders = store.list_folders(&account.id)?;
    if folders.is_empty() {
        return Ok(false);
    }
    let names = folders
        .iter()
        .map(|f| decode_modified_utf7(&f.path).to_lowercase())
        .collect();
    let snapshot = fetch_label_colors_from(account, url, Some(&names), cursor).await?;
    let paths: Vec<String> = folders.iter().map(|folder| folder.path.clone()).collect();
    let mut matched = match_folder_colors(&paths, &snapshot.colors);
    let mut changes = Vec::new();
    for mut folder in folders {
        let (bg, fg) = if let Some((bg, fg)) = matched.remove(&folder.path) {
            (Some(bg), fg)
        } else {
            let name = decode_modified_utf7(&folder.path).to_lowercase();
            if snapshot.unresolved.contains(&name) {
                continue;
            }
            (None, None)
        };
        if folder.color != bg || folder.text_color != fg {
            folder.color = bg;
            folder.text_color = fg;
            changes.push(folder);
        }
    }
    store.apply_folder_color_changes(&changes)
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

    fn cached_folders(paths: &[&str]) -> Store {
        use crate::model::{Folder, FolderRole};
        let store = Store::open_in_memory().unwrap();
        store.migrate().unwrap();
        store
            .upsert_account("gmail", "Gmail", "roman@gmail.com")
            .unwrap();
        for path in paths {
            store
                .upsert_folder(&Folder {
                    account_id: "gmail".into(),
                    path: path.to_string(),
                    name: path.to_string(),
                    role: FolderRole::Other,
                    uidvalidity: 1,
                    uidnext: 1,
                    last_sync_at: None,
                    modseq: None,
                    delimiter: Some("/".into()),
                    color: Some("#123456".into()),
                    text_color: Some("#ffffff".into()),
                })
                .unwrap();
        }
        store
    }

    fn assert_colors(store: &Store, path: &str, bg: Option<&str>, fg: Option<&str>) {
        let folder = store.get_folder("gmail", path).unwrap().unwrap();
        assert_eq!(
            (folder.color.as_deref(), folder.text_color.as_deref()),
            (bg, fg),
            "{path}"
        );
    }

    async fn local_sync(
        store: &Store,
        cursor: &mut usize,
        replies: &[(&str, u16, &str)],
    ) -> Result<bool, MailError> {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        const ROOT: &str = "/gmail/v1/users/me/labels";
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let mut account = gmail_account("imap.gmail.com");
        if let AuthConfig::OAuth2 { token_endpoint, .. } = &mut account.auth {
            *token_endpoint = format!("{base}/token");
        }
        let server = async move {
            let token = (
                "/token",
                200,
                r#"{"access_token":"local-token","expires_in":3600,"token_type":"Bearer"}"#,
            );
            for &(suffix, status, body) in std::iter::once(&token).chain(replies) {
                let (socket, _) = listener.accept().await.unwrap();
                let mut socket = BufReader::new(socket);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(socket.read_line(&mut headers).await.unwrap() > 0);
                }
                if suffix == "/token" {
                    assert!(headers.starts_with("POST /token HTTP/1.1\r\n"));
                    let headers = headers.to_ascii_lowercase();
                    let len = headers
                        .lines()
                        .find_map(|s| s.strip_prefix("content-length: "))
                        .unwrap();
                    let mut form = vec![0; len.parse().unwrap()];
                    socket.read_exact(&mut form).await.unwrap();
                    assert!(String::from_utf8(form)
                        .unwrap()
                        .contains("refresh_token=refresh"));
                } else {
                    assert!(
                        headers.starts_with(&format!("GET {ROOT}{suffix} HTTP/1.1\r\n")),
                        "{headers}"
                    );
                    assert!(headers
                        .to_ascii_lowercase()
                        .contains("\r\nauthorization: bearer local-token\r\n"));
                }
                let response = format!("HTTP/1.1 {status} Status\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        };
        let url = format!("{base}{ROOT}");
        let sync = sync_label_colors_from(store, &account, &url, cursor);
        let (_, result) =
            tokio::time::timeout(Duration::from_secs(8), async { tokio::join!(server, sync) })
                .await
                .expect("requête Gmail locale manquante");
        result
    }

    #[tokio::test]
    async fn list_then_get_only_missing_local_user_colors_and_detect_real_changes() {
        let path = "&AMk-t&AOk-/Vacances";
        let store = cached_folders(&[path, "Famille"]);
        let list = r##"{"labels":[
            {"id":"INBOX","name":"INBOX","type":"system"},
            {"id":"Label_0","name":"Masqué","type":"user"},
            {"id":"Label_1","name":"Famille","type":"user","color":{"backgroundColor":"#16A765"}},
            {"id":"Label_2","name":"Été/Vacances","type":"user","labelListVisibility":"labelShow","messageListVisibility":"show"}
        ]}"##;
        let detail = r##"{"id":"Label_2","name":"Été/Vacances","type":"user","messagesTotal":8,"color":{"backgroundColor":"#FB4C2F","textColor":"#FFFFFF"}}"##;
        let replies = [("", 200, list), ("/Label_2", 200, detail)];
        assert!(local_sync(&store, &mut 0, &replies).await.unwrap());
        assert_colors(&store, path, Some("#fb4c2f"), Some("#ffffff"));
        assert_colors(&store, "Famille", Some("#16a765"), None);
        assert!(!local_sync(&store, &mut 0, &replies).await.unwrap());
    }

    #[tokio::test]
    async fn only_a_confirmed_removal_clears_the_cache_even_on_partial_failure() {
        let store = cached_folders(&["Erreur", "Retrait", "Invalide", "Quota", "Reporté"]);
        let list = r#"{"labels":[
            {"id":"Label_1","name":"Erreur","type":"user"},
            {"id":"Label_2","name":"Retrait","type":"user"},
            {"id":"Label_3","name":"Invalide","type":"user"},
            {"id":"Label_4","name":"Quota","type":"user"},
            {"id":"Label_5","name":"Reporté","type":"user"}
        ]}"#;
        let replies = [
            ("", 200, list),
            ("/Label_1", 503, r#"{"error":{"code":503}}"#),
            (
                "/Label_2",
                200,
                r#"{"id":"Label_2","name":"Retrait","type":"user","threadsTotal":3}"#,
            ),
            (
                "/Label_3",
                200,
                r#"{"id":"Label_3","name":"Invalide","type":"user","color":{"backgroundColor":"red"}}"#,
            ),
            ("/Label_4", 429, r#"{"error":{"code":429}}"#),
        ];
        let mut cursor = 0;
        assert!(local_sync(&store, &mut cursor, &replies).await.unwrap());
        assert_eq!(cursor, 4);
        assert_colors(&store, "Retrait", None, None);
        for path in ["Erreur", "Invalide", "Quota", "Reporté"] {
            assert_colors(&store, path, Some("#123456"), Some("#ffffff"));
        }
        assert!(!local_sync(
            &store,
            &mut cursor,
            &[("", 200, list), ("/Label_5", 403, "{}")]
        )
        .await
        .unwrap());
    }

    #[tokio::test]
    async fn detail_batch_is_bounded_and_preserves_deferred_colors() {
        let paths: Vec<_> = (0..=MAX_DETAILS).map(|i| format!("Projet {i}")).collect();
        let store = cached_folders(&paths.iter().map(String::as_str).collect::<Vec<_>>());
        let labels: Vec<_> = paths.iter().enumerate().map(|(i, name)| {
            serde_json::json!({"id":format!("Label_{i:03}"),"name":name,"type":"user"})
        }).collect();
        let list = serde_json::json!({"labels":labels}).to_string();
        let details: Vec<_> = labels
            .iter()
            .take(MAX_DETAILS)
            .map(|label| {
                (
                    format!("/{}", label["id"].as_str().unwrap()),
                    label.to_string(),
                )
            })
            .collect();
        let mut replies = vec![("", 200, list.as_str())];
        replies.extend(
            details
                .iter()
                .map(|(path, body)| (path.as_str(), 200, body.as_str())),
        );
        let mut cursor = 0;
        assert!(local_sync(&store, &mut cursor, &replies).await.unwrap());
        assert_eq!(cursor, MAX_DETAILS);
        assert_colors(&store, &paths[0], None, None);
        assert_colors(
            &store,
            &paths[MAX_DETAILS],
            Some("#123456"),
            Some("#ffffff"),
        );
    }

    #[test]
    fn plan_deduplicates_user_ids_and_ignores_system_or_missing_ids() {
        let labels = parse_list(
            br#"{"labels":[
            {"id":"INBOX","name":"INBOX","type":"system"},
            {"name":"Sans id","type":"user"},
            {"id":"Label_2","name":"Projet","type":"user"},
            {"id":"Label_2","name":"Projet","type":"user"}
        ]}"#,
        )
        .unwrap();
        let (mut snapshot, pending) = LabelSnapshot::from_list(labels, None).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, "Label_2");
        let wrong =
            serde_json::from_str(r#"{"id":"Label_3","name":"Projet","type":"user"}"#).unwrap();
        snapshot.apply_detail(&pending[0], wrong);
        assert!(snapshot.unresolved.contains("projet"));
        assert!(snapshot.unresolved.contains("sans id"));
    }

    #[tokio::test]
    async fn list_errors_do_not_clear_the_cache() {
        let store = cached_folders(&["Projet"]);
        for (status, body) in [(500, "{}"), (200, "{}"), (200, "not-json")] {
            assert!(local_sync(&store, &mut 0, &[("", status, body)])
                .await
                .is_err());
            assert_colors(&store, "Projet", Some("#123456"), Some("#ffffff"));
        }
    }

    #[tokio::test]
    async fn password_non_google_and_throttled_accounts_never_touch_the_cache() {
        let store = cached_folders(&["Projet"]);
        let mut account = gmail_account("imap.gmail.com");
        account.auth = AuthConfig::Password {
            password: "secret".into(),
        };
        assert!(!sync_label_colors_if_changed(&store, &account)
            .await
            .unwrap());
        assert!(fetch_label_colors(&account).await.unwrap().is_empty());
        let mut account = gmail_account("imap.gmail.com");
        if let AuthConfig::OAuth2 { token_endpoint, .. } = &mut account.auth {
            *token_endpoint = "https://example.org/token".into();
        }
        assert!(!sync_label_colors_if_changed(&store, &account)
            .await
            .unwrap());
        let account = gmail_account("imap.gmail.com");
        let refresh = store.gmail_refreshes.for_account(&account.id);
        let mut running = refresh.lock().await;
        assert!(!sync_label_colors_if_changed(&store.clone(), &account)
            .await
            .unwrap());
        running.started = Some(Instant::now());
        drop(running);
        assert!(!sync_label_colors_if_changed(&store, &account)
            .await
            .unwrap());
        assert_colors(&store, "Projet", Some("#123456"), Some("#ffffff"));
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
