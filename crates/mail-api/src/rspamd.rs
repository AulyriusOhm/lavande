//! Client Rspamd : le verdict anti-spam d'un message, calculé sur ses octets
//! RFC 5322 avant tout triage. Rspamd vit sur la boucle locale, en clair :
//! aucun TLS ni authentification, et un délai si court qu'un Rspamd muet ne
//! retarde jamais la synchro.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::time::Duration;

use lavande_mail::config::AccountConfig;
use lavande_mail::imap;
use lavande_mail::model::{FolderRole, Message};
use reqwest::header::CONTENT_TYPE;
use reqwest::Client;
use serde::Deserialize;

use crate::decision::{self, DecisionConfig};
use crate::error::ApiError;
use crate::state::AppState;

/// Rspamd répond en millisecondes quand il est là : au-delà, il n'y est pas.
const CHECK_TIMEOUT: Duration = Duration::from_secs(2);

/// Borne du lot entier : une première synchronisation de gros dossier ne doit
/// pas retenir la veille plus longtemps que le triage ne le fait.
const SCORING_BATCH_TIMEOUT: Duration = Duration::from_secs(8);

/// Taille maximale d'un message téléchargé pour le scoring (2 Mio) : inutile
/// de rapatrier des pièces jointes massives sur IMAP juste pour noter le spam.
const MAX_SCORING_BYTES: u32 = 2 * 1024 * 1024;

const KIND: &str = "rspamd";

#[derive(Clone, Debug, PartialEq)]
pub struct RspamdVerdict {
    pub score: f64,
    pub action: String,
}

/// En-têtes SMTP reconstruits depuis le brut RFC 5322 pour que Rspamd puisse
/// exécuter SPF, DNSBL et DMARC même en post-IMAP (où la connexion vient de
/// `127.0.0.1`).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
struct CheckHeaders {
    ip: Option<String>,
    from: Option<String>,
    rcpt: Option<String>,
}

/// Réponse `checkv2` : les champs utiles seulement, le reste (symboles,
/// explications) n'est pas stocké.
#[derive(Debug, Deserialize)]
struct CheckReply {
    score: f64,
    action: String,
}

/// Client du scoring. Un client par lot suffit : il porte le délai court et
/// ne garde aucun état.
pub fn http_client() -> Result<Client, ApiError> {
    Client::builder()
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(|error| ApiError::internal(KIND, format!("client HTTP : {error}")))
}

/// Note un message : POST de ses octets bruts sur `/checkv2`, accompagné de
/// `Pass: all` (évite que Rspamd court-circuite les règles sur `127.0.0.1`) et
/// des en-têtes `IP`/`From`/`Rcpt` extraits du brut pour SPF/DNSBL/DMARC.
pub async fn check(client: &Client, url: &str, raw: &[u8]) -> Result<RspamdVerdict, ApiError> {
    let endpoint = format!("{}/checkv2", url.trim_end_matches('/'));
    let headers = extract_check_headers(raw);
    let mut request = client
        .post(&endpoint)
        .header(CONTENT_TYPE, "message/rfc822")
        .header("Pass", "all");
    if let Some(ip) = headers.ip {
        request = request.header("IP", ip);
    }
    if let Some(from) = headers.from {
        request = request.header("From", from);
    }
    if let Some(rcpt) = headers.rcpt {
        request = request.header("Rcpt", rcpt);
    }
    let response =
        request.body(raw.to_vec()).send().await.map_err(|error| {
            ApiError::transport(KIND, format!("{endpoint} injoignable : {error}"))
        })?;
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| ApiError::transport(KIND, format!("réponse interrompue : {error}")))?;
    if !status.is_success() {
        return Err(ApiError::gateway(
            KIND,
            format!("{endpoint} a répondu {status}"),
        ));
    }
    let reply: CheckReply = serde_json::from_slice(&bytes).map_err(|error| {
        ApiError::gateway(KIND, format!("verdict illisible sur {endpoint} : {error}"))
    })?;
    Ok(RspamdVerdict {
        score: reply.score,
        action: reply.action,
    })
}

/// `true` quand le verdict atteint le seuil de la configuration : un message
/// jamais noté (`None`) n'est jamais du spam.
pub fn is_spam(verdict_score: Option<f64>, threshold: f64) -> bool {
    verdict_score.is_some_and(|score| score >= threshold)
}

/// `true` quand Rspamd doit couper la notification d'un message : le scoring
/// est activé, l'expéditeur n'est pas dans les règles de confiance, et le score
/// atteint le seuil configuré.
pub fn blocks_notification(config: &DecisionConfig, message: &Message) -> bool {
    config.rspamd_enabled
        && !decision::is_trusted_sender(
            &message.from.email,
            &config.trusted_senders,
            &config.trusted_domains,
        )
        && is_spam(message.spam_score, config.rspamd_threshold)
}

/// Seuls les dossiers de réception (`Inbox` et dossiers personnels `Other`)
/// sont scorés : jamais `Sent`, `Drafts`, `Archive`, `Trash` ni `Spam`.
pub(crate) fn is_scorable_folder(role: Option<FolderRole>, folder_path: &str) -> bool {
    match role {
        Some(FolderRole::Inbox | FolderRole::Other) => true,
        Some(_) => false,
        None => folder_path.eq_ignore_ascii_case("INBOX"),
    }
}

/// Note les messages que la synchronisation vient d'insérer. Les candidats sont
/// filtrés en base avant d'ouvrir la session IMAP (déjà scorés, expéditeurs de
/// confiance, messages trop volumineux exclus), puis lus dans un unique
/// `SELECT` (`BODY.PEEK[]`, aucun `\Seen` posé) et persistés au fil de l'eau.
///
/// Silencieux et borné : si Rspamd est injoignable, le lot s'arrête dès le
/// premier échec transport avec un unique `warn` ; un timeout de lot conserve
/// tous les messages déjà notés.
pub async fn score_new_uids(
    state: &AppState,
    config: &AccountConfig,
    folder_path: &str,
    uids: &[u32],
) {
    if uids.is_empty() {
        return;
    }
    let Ok(settings) = state.decision_config() else {
        return;
    };
    if !settings.rspamd_enabled {
        return;
    }
    let url = settings.rspamd_url.trim();
    if url.is_empty() {
        return;
    }
    let role = state
        .store()
        .get_folder(&config.id, folder_path)
        .ok()
        .flatten()
        .map(|folder| folder.role);
    if !is_scorable_folder(role, folder_path) {
        return;
    }

    let to_score: Vec<u32> = uids
        .iter()
        .copied()
        .filter(|uid| {
            let Ok(Some(message)) = state.store().get_message(&config.id, folder_path, *uid) else {
                return false;
            };
            if message.spam_score.is_some() || message.size > MAX_SCORING_BYTES {
                return false;
            }
            !decision::is_trusted_sender(
                &message.from.email,
                &settings.trusted_senders,
                &settings.trusted_domains,
            )
        })
        .collect();
    if to_score.is_empty() {
        return;
    }

    let Ok(client) = http_client() else {
        return;
    };
    let scoring = async {
        let mut session = match imap::connect_with(config, state.tls()).await {
            Ok(session) => session,
            Err(error) => {
                tracing::debug!(account = %config.id, error = %error, "session de scoring indisponible");
                return;
            }
        };
        if let Err(error) = session.select(folder_path).await {
            tracing::debug!(
                account = %config.id,
                folder = folder_path,
                error = %error,
                "dossier inaccessible pour le scoring"
            );
            let _ = session.logout().await;
            return;
        }
        for uid in to_score {
            let raw = match imap::fetch_raw_selected(&mut session, uid).await {
                Ok(raw) => raw,
                Err(error) => {
                    tracing::debug!(
                        account = %config.id,
                        folder = folder_path,
                        uid,
                        error = %error,
                        "brut introuvable pour le scoring"
                    );
                    continue;
                }
            };
            let verdict = match check(&client, url, &raw).await {
                Ok(verdict) => verdict,
                Err(error) => {
                    if error.is_transient() {
                        tracing::warn!(
                            account = %config.id,
                            folder = folder_path,
                            url = %url,
                            error = %error.message(),
                            "Rspamd injoignable, lot de scoring interrompu"
                        );
                        break;
                    }
                    tracing::warn!(
                        account = %config.id,
                        folder = folder_path,
                        uid,
                        error = %error.message(),
                        "verdict Rspamd ignoré"
                    );
                    continue;
                }
            };
            if let Err(error) = state.store().set_spam_score(
                &config.id,
                folder_path,
                uid,
                verdict.score,
                &verdict.action,
            ) {
                tracing::debug!(
                    account = %config.id,
                    folder = folder_path,
                    uid,
                    error = %error,
                    "score Rspamd non rangé"
                );
            }
        }
        if let Err(error) = session.logout().await {
            tracing::debug!(error = %error, "fermeture de la session de scoring");
        }
    };
    if tokio::time::timeout(SCORING_BATCH_TIMEOUT, scoring)
        .await
        .is_err()
    {
        tracing::debug!(account = %config.id, folder = folder_path, "scoring Rspamd expiré");
    }
}

/// Extrait du bloc d'en-têtes RFC 5322 les informations utiles à `/checkv2` :
/// - `IP` : première adresse publique trouvée dans les en-têtes `Received:`
/// - `From` : adresse de `Return-Path:` ou, à défaut, de `From:`
/// - `Rcpt` : adresse de `Delivered-To:` ou, à défaut, de `To:`
fn extract_check_headers(raw: &[u8]) -> CheckHeaders {
    let header_block = split_header_block(raw);
    let text = String::from_utf8_lossy(header_block);
    let mut headers = Vec::<(String, String)>::new();
    for line in text.lines() {
        let line = line.trim_end_matches('\r');
        if line.starts_with(' ') || line.starts_with('\t') {
            if let Some((_, value)) = headers.last_mut() {
                value.push(' ');
                value.push_str(line.trim());
            }
        } else if let Some((name, value)) = line.split_once(':') {
            headers.push((name.trim().to_ascii_lowercase(), value.trim().to_string()));
        }
    }

    let ip = headers
        .iter()
        .filter(|(name, _)| name == "received")
        .find_map(|(_, value)| first_public_ip(value))
        .map(|ip| ip.to_string());

    let return_path = headers
        .iter()
        .find(|(name, _)| name == "return-path")
        .and_then(|(_, value)| extract_email(value));
    let from_header = headers
        .iter()
        .find(|(name, _)| name == "from")
        .and_then(|(_, value)| extract_email(value));

    let delivered_to = headers
        .iter()
        .find(|(name, _)| name == "delivered-to")
        .and_then(|(_, value)| extract_email(value));
    let to_header = headers
        .iter()
        .find(|(name, _)| name == "to")
        .and_then(|(_, value)| extract_email(value));

    CheckHeaders {
        ip,
        from: return_path.or(from_header),
        rcpt: delivered_to.or(to_header),
    }
}

fn split_header_block(raw: &[u8]) -> &[u8] {
    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
        return &raw[..pos];
    }
    if let Some(pos) = raw.windows(2).position(|w| w == b"\n\n") {
        return &raw[..pos];
    }
    raw
}

fn extract_email(value: &str) -> Option<String> {
    let sanitized: String = value.chars().filter(|c| *c != '\r' && *c != '\n').collect();
    let candidate = match (sanitized.find('<'), sanitized.find('>')) {
        (Some(start), Some(end)) if end > start + 1 => &sanitized[start + 1..end],
        _ => sanitized.split(',').next().unwrap_or(&sanitized),
    };
    let trimmed = candidate.trim();
    if trimmed.contains('@') && !trimmed.contains(char::is_whitespace) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn first_public_ip(received: &str) -> Option<IpAddr> {
    for token in received
        .split(|c: char| c.is_whitespace() || matches!(c, '[' | ']' | '(' | ')' | ',' | ';'))
    {
        let candidate = token
            .strip_prefix("IPv6:")
            .or_else(|| token.strip_prefix("ipv6:"))
            .unwrap_or(token);
        if let Ok(ip) = candidate.parse::<IpAddr>() {
            if is_public_ip(ip) {
                return Some(ip);
            }
        }
    }
    None
}

fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => is_public_v6(v6),
    }
}

fn is_public_v4(v4: Ipv4Addr) -> bool {
    let [a, b, ..] = v4.octets();
    !(v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_unspecified()
        || v4.is_multicast()
        || (a == 100 && (64..=127).contains(&b))) // CGNAT RFC 6598
}

fn is_public_v6(v6: Ipv6Addr) -> bool {
    let segments = v6.segments();
    let is_ula = (segments[0] & 0xfe00) == 0xfc00;
    let is_link_local = (segments[0] & 0xffc0) == 0xfe80;
    !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || is_ula || is_link_local)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use axum::extract::State as AxumState;
    use axum::http::{HeaderMap, StatusCode};
    use axum::routing::post;
    use axum::{Json, Router};
    use lavande_mail::model::{Address, Flags, PgpState};
    use serde_json::json;
    use tokio::sync::Mutex;

    fn sample_message(from_email: &str, spam_score: Option<f64>) -> Message {
        Message {
            account_id: "perso".to_string(),
            folder_path: "INBOX".to_string(),
            uid: 1,
            uidvalidity: 1,
            thread_id: "t1".to_string(),
            message_id: None,
            in_reply_to: None,
            references: Vec::new(),
            from: Address {
                name: None,
                email: from_email.to_string(),
            },
            to: Vec::new(),
            cc: Vec::new(),
            subject: "Test".to_string(),
            date: None,
            flags: Flags {
                unread: true,
                starred: false,
                answered: false,
            },
            size: 1024,
            pgp: PgpState::None,
            pgp_detail: None,
            preview: String::new(),
            body_text: None,
            body_html: None,
            spam_score,
            spam_action: spam_score.map(|_| "add header".to_string()),
            attachments: Vec::new(),
        }
    }

    #[test]
    fn un_message_jamais_note_n_est_pas_du_spam() {
        assert!(!is_spam(None, 6.0));
    }

    #[test]
    fn le_seuil_est_inclusif() {
        assert!(is_spam(Some(6.0), 6.0));
        assert!(is_spam(Some(7.5), 6.0));
        assert!(!is_spam(Some(5.9), 6.0));
    }

    #[test]
    fn blocks_notification_respects_enabled_and_trusted_senders() {
        let msg = sample_message("alice@banque.fr", Some(12.0));

        // Rspamd désactivé : un ancien score en base ne coupe jamais la notif.
        let disabled = DecisionConfig::default();
        assert!(!blocks_notification(&disabled, &msg));

        // Rspamd activé : le score haut coupe la notif.
        let enabled = DecisionConfig {
            rspamd_enabled: true,
            ..DecisionConfig::default()
        };
        assert!(blocks_notification(&enabled, &msg));

        // Expéditeur de confiance : prime sur le score Rspamd.
        let trusted_sender = DecisionConfig {
            rspamd_enabled: true,
            trusted_senders: vec!["alice@banque.fr".to_string()],
            ..DecisionConfig::default()
        };
        assert!(!blocks_notification(&trusted_sender, &msg));

        // Domaine de confiance : prime également.
        let trusted_domain = DecisionConfig {
            rspamd_enabled: true,
            trusted_domains: vec!["banque.fr".to_string()],
            ..DecisionConfig::default()
        };
        assert!(!blocks_notification(&trusted_domain, &msg));
    }

    #[test]
    fn seuls_les_dossiers_de_reception_sont_scores() {
        assert!(is_scorable_folder(Some(FolderRole::Inbox), "INBOX"));
        assert!(is_scorable_folder(Some(FolderRole::Other), "Clients"));
        assert!(!is_scorable_folder(Some(FolderRole::Sent), "Sent"));
        assert!(!is_scorable_folder(Some(FolderRole::Drafts), "Drafts"));
        assert!(!is_scorable_folder(Some(FolderRole::Archive), "Archive"));
        assert!(!is_scorable_folder(Some(FolderRole::Trash), "Trash"));
        assert!(!is_scorable_folder(Some(FolderRole::Spam), "Junk"));
        assert!(is_scorable_folder(None, "INBOX"));
        assert!(!is_scorable_folder(None, "Sent"));
    }

    #[test]
    fn extrait_les_en_tetes_smtp_pour_rspamd() {
        let raw = concat!(
            "Return-Path: <bounce@sender.example>\r\n",
            "Delivered-To: moi@lavande.test\r\n",
            "Received: from internal.lan ([192.168.1.10]) by mx.local\r\n",
            "Received: from mail.sender.example ([93.184.216.34])\r\n",
            "  by mx.lavande.test with ESMTPS\r\n",
            "From: Expéditeur <news@sender.example>\r\n",
            "To: Moi <moi@lavande.test>\r\n",
            "Subject: Promo\r\n\r\n",
            "corps\r\n",
        );
        let headers = extract_check_headers(raw.as_bytes());
        assert_eq!(headers.ip.as_deref(), Some("93.184.216.34"));
        assert_eq!(headers.from.as_deref(), Some("bounce@sender.example"));
        assert_eq!(headers.rcpt.as_deref(), Some("moi@lavande.test"));
    }

    type CapturedHeaders = Arc<Mutex<Vec<(String, String)>>>;

    /// Le démon Rspamd simulé : un POST `/checkv2` rend le verdict attendu et
    /// enregistre les en-têtes reçus.
    async fn start_mock(
        score: f64,
        action: &'static str,
    ) -> (String, Arc<AtomicUsize>, CapturedHeaders) {
        let hits = Arc::new(AtomicUsize::new(0));
        let captured: CapturedHeaders = Arc::new(Mutex::new(Vec::new()));
        let router = Router::new()
            .route(
                "/checkv2",
                post(
                    move |AxumState((counter, captured)): AxumState<(
                        Arc<AtomicUsize>,
                        CapturedHeaders,
                    )>,
                          headers: HeaderMap| async move {
                        counter.fetch_add(1, Ordering::SeqCst);
                        let mut guard = captured.lock().await;
                        for (name, value) in &headers {
                            if let Ok(v) = value.to_str() {
                                guard.push((name.as_str().to_string(), v.to_string()));
                            }
                        }
                        Json(json!({
                            "score": score,
                            "action": action,
                            "symbols": {"R_SPF_ALLOW": {"score": 0.0}},
                        }))
                    },
                ),
            )
            .with_state((hits.clone(), captured.clone()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("écoute");
        let address = listener.local_addr().expect("adresse");
        tokio::spawn(async move {
            axum::serve(listener, router).await.expect("serveur");
        });
        (format!("http://{address}"), hits, captured)
    }

    #[tokio::test]
    async fn le_verdict_checkv2_est_lu_avec_ses_en_tetes() {
        let (url, hits, captured) = start_mock(7.5, "add header").await;
        let client = http_client().expect("client");
        let raw = concat!(
            "Received: from spammer.example ([93.184.216.34]) by mx.local\r\n",
            "From: Spammeur <spam@spammer.example>\r\n",
            "To: Moi <moi@lavande.test>\r\n",
            "Subject: gagnez gros\r\n\r\n",
            "corps",
        );
        let verdict = check(&client, &url, raw.as_bytes()).await.expect("verdict");
        assert_eq!(
            verdict,
            RspamdVerdict {
                score: 7.5,
                action: "add header".to_string(),
            }
        );
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert!(is_spam(Some(verdict.score), 6.0));
        let sent = captured.lock().await;
        assert!(sent.iter().any(|(k, v)| k == "pass" && v == "all"));
        assert!(sent.iter().any(|(k, v)| k == "ip" && v == "93.184.216.34"));
        assert!(sent
            .iter()
            .any(|(k, v)| k == "from" && v == "spam@spammer.example"));
        assert!(sent
            .iter()
            .any(|(k, v)| k == "rcpt" && v == "moi@lavande.test"));
    }

    /// Un Rspamd qui répond autre chose qu'un JSON exploitable est une erreur,
    /// jamais un verdict vide : le mail reste non noté.
    #[tokio::test]
    async fn une_reponse_illisible_est_une_erreur() {
        let router = Router::new().route(
            "/checkv2",
            post(|| async { (StatusCode::OK, "pas du JSON") }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("écoute");
        let address = listener.local_addr().expect("adresse");
        tokio::spawn(async move {
            axum::serve(listener, router).await.expect("serveur");
        });
        let client = http_client().expect("client");
        let error = check(&client, &format!("http://{address}"), b"Subject: x\r\n\r\n")
            .await
            .expect_err("refus");
        assert_eq!(error.kind(), KIND);
    }
}
