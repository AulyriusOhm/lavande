//! Client Rspamd local (sans TLS) : scoring `/checkv2` sur RFC 5322 brut et
//! apprentissage bayésien `/learnspam` / `/learnham`. Timeout court pour ne jamais bloquer la synchro.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::Utc;
use lavande_mail::config::AccountConfig;
use lavande_mail::imap::{self, SelectedMutation};
use lavande_mail::model::{FolderRole, Message};
use lavande_mail::store::{MailDecision, Mutation};
use reqwest::header::CONTENT_TYPE;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tokio::sync::RwLockReadGuard;

use crate::decision::{self, DecisionConfig};
use crate::error::ApiError;
use crate::state::AppState;

/// Rspamd répond en millisecondes quand il est là : au-delà, il n'y est pas.
const CHECK_TIMEOUT: Duration = Duration::from_secs(2);

/// Borne du lot entier : une première synchronisation de gros dossier ne doit
/// pas retenir la veille plus longtemps que le triage ne le fait.
const SCORING_BATCH_TIMEOUT: Duration = Duration::from_secs(8);

/// Taille maximale d'un message téléchargé pour le scoring ou l'apprentissage
/// (2 Mio) : inutile de rapatrier des pièces jointes massives sur IMAP.
const MAX_SCORING_BYTES: u32 = 2 * 1024 * 1024;

/// Nombre maximal de messages envoyés à `/learnspam` ou `/learnham` sur un
/// déplacement en lot.
const MAX_LEARN_BATCH: usize = 10;

/// Confiance attribuée à un verdict phishing remonté par les symboles Rspamd.
const RSPAMD_PHISHING_CONF: f64 = 0.95;

const KIND: &str = "rspamd";

#[derive(Clone, Debug, PartialEq)]
pub struct RspamdVerdict {
    pub score: f64,
    pub action: String,
    /// Symboles sécurité/phishing retenus parmi ceux renvoyés par `/checkv2`.
    pub symbols: Vec<String>,
}

/// Direction d'apprentissage Rspamd lors d'un déplacement vers ou hors Spam.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LearnKind {
    Spam,
    Ham,
}

impl LearnKind {
    fn path(self) -> &'static str {
        match self {
            LearnKind::Spam => "/learnspam",
            LearnKind::Ham => "/learnham",
        }
    }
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

/// Réponse `checkv2` : score, action et table des symboles déclenchés.
#[derive(Debug, Deserialize)]
struct CheckReply {
    score: f64,
    action: String,
    #[serde(default)]
    symbols: HashMap<String, serde_json::Value>,
}

/// Résultat du test manuel de l’extension : état des workers normal
/// (`:11333`) et contrôleur (`:11334`), latence et compteurs en base.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RspamdProbeResponse {
    pub ok: bool,
    pub url: String,
    pub controller_ok: bool,
    pub controller_url: String,
    pub latency_ms: Option<u64>,
    pub scored_count: u64,
    pub spam_count: u64,
    pub phishing_count: u64,
    pub error: Option<String>,
}

// Une seule opération par garde : laisser passer une révocation en attente
// avant de relire la configuration, sans jamais reprendre le verrou en lecture.
async fn permit(state: &AppState) -> Result<(RwLockReadGuard<'_, ()>, DecisionConfig), ApiError> {
    let guard = state.rspamd_gate.read().await;
    let settings = state.decision_config()?;
    if !settings.rspamd_enabled || settings.rspamd_url != "http://127.0.0.1:11333" {
        return Err(ApiError::bad_request(
            KIND,
            "Extension Rspamd inactive ou mal configurée",
        ));
    }
    Ok((guard, settings))
}

/// Teste la connectivité Rspamd (`GET /ping` sur le worker normal et le worker
/// contrôleur) et renvoie les compteurs de mails scorés en base.
pub async fn probe(state: &AppState) -> Result<RspamdProbeResponse, ApiError> {
    let (_guard, settings) = permit(state).await?;
    let base = settings.rspamd_url;
    let ctrl = controller_url(&base);
    let (scored_count, spam_count, phishing_count) = state
        .store()
        .spam_stats(settings.rspamd_threshold)
        .unwrap_or((0, 0, 0));

    let Ok(client) = http_client() else {
        return Ok(RspamdProbeResponse {
            ok: false,
            url: base,
            controller_ok: false,
            controller_url: ctrl,
            latency_ms: None,
            scored_count,
            spam_count,
            phishing_count,
            error: Some("Client HTTP indisponible".to_string()),
        });
    };

    let (worker, controller) = tokio::join!(
        async {
            let started = Instant::now();
            ping_worker(&client, &base)
                .await
                .map(|()| started.elapsed().as_millis() as u64)
        },
        ping_worker(&client, &ctrl)
    );
    let (ok, latency_ms, error) = match worker {
        Ok(ms) => (true, Some(ms), None),
        Err(err) => (false, None, Some(err)),
    };
    let controller_ok = controller.is_ok();

    Ok(RspamdProbeResponse {
        ok,
        url: base,
        controller_ok,
        controller_url: ctrl,
        latency_ms,
        scored_count,
        spam_count,
        phishing_count,
        error,
    })
}

async fn ping_worker(client: &Client, base: &str) -> Result<(), String> {
    let endpoint = format!("{}/ping", base.trim_end_matches('/'));
    let response = client
        .get(&endpoint)
        .send()
        .await
        .map_err(|err| format!("{endpoint} injoignable : {err}"))?;
    if !response.status().is_success() {
        return Err(format!("{endpoint} a répondu {}", response.status()));
    }
    let body = super::services::read_limited(response, 1024)
        .await
        .map_err(|_| "Réponse de la sonde invalide.")?;
    if body.trim_ascii().eq_ignore_ascii_case(b"pong") {
        Ok(())
    } else {
        Err(format!("réponse inattendue de {endpoint}"))
    }
}

/// Client du scoring et de l'apprentissage.
fn http_client() -> Result<Client, ApiError> {
    Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(|error| ApiError::internal(KIND, format!("client HTTP : {error}")))
}

/// Note un message : POST de ses octets bruts sur `/checkv2`, accompagné de
/// `Pass: all` (évite que Rspamd court-circuite les règles sur `127.0.0.1`) et
/// des en-têtes `IP`/`From`/`Rcpt` extraits du brut pour SPF/DNSBL/DMARC.
async fn check(client: &Client, url: &str, raw: &[u8]) -> Result<RspamdVerdict, ApiError> {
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
    if !status.is_success() {
        return Err(ApiError::gateway(
            KIND,
            format!("{endpoint} a répondu {status}"),
        ));
    }
    let bytes = super::services::read_limited(response, 1024 * 1024).await?;
    let reply: CheckReply = serde_json::from_slice(&bytes).map_err(|error| {
        ApiError::gateway(KIND, format!("verdict illisible sur {endpoint} : {error}"))
    })?;
    let symbols = extract_security_symbols(&reply.symbols);
    Ok(RspamdVerdict {
        score: reply.score,
        action: reply.action,
        symbols,
    })
}

/// Envoie un message brut à `/learnspam` ou `/learnham` pour entraîner le
/// classifieur bayésien de Rspamd. Sur une installation standard, le worker
/// contrôleur écoute sur `:11334` quand le worker normal est sur `:11333`.
async fn learn(client: &Client, url: &str, kind: LearnKind, raw: &[u8]) -> Result<(), ApiError> {
    let base = controller_url(url);
    let endpoint = format!("{}{}", base.trim_end_matches('/'), kind.path());
    let response = client
        .post(&endpoint)
        .header(CONTENT_TYPE, "message/rfc822")
        .body(raw.to_vec())
        .send()
        .await
        .map_err(|error| ApiError::transport(KIND, format!("{endpoint} injoignable : {error}")))?;
    let status = response.status();
    if !status.is_success() {
        return Err(ApiError::gateway(
            KIND,
            format!("{endpoint} a répondu {status}"),
        ));
    }
    Ok(())
}

/// Dérive l'URL du worker contrôleur Rspamd (`:11334`) depuis l'URL du worker
/// normal (`:11333`). Toute autre URL/port (proxy inverse, mock de test) est
/// conservée telle quelle.
pub(crate) fn controller_url(url: &str) -> String {
    let trimmed = url.trim().trim_end_matches('/');
    if let Some(prefix) = trimmed.strip_suffix(":11333") {
        format!("{prefix}:11334")
    } else {
        trimmed.to_string()
    }
}

/// Détermine si un déplacement de dossier doit déclencher un apprentissage
/// Rspamd : vers `Spam` -> `LearnKind::Spam`, depuis `Spam` vers un dossier
/// sain (hors `Trash`/`Spam`) -> `LearnKind::Ham`.
pub fn learn_direction(
    from_role: Option<FolderRole>,
    to_role: Option<FolderRole>,
) -> Option<LearnKind> {
    match (from_role, to_role) {
        (from, Some(FolderRole::Spam)) if from != Some(FolderRole::Spam) => Some(LearnKind::Spam),
        (
            Some(FolderRole::Spam),
            Some(FolderRole::Inbox | FolderRole::Other | FolderRole::Archive),
        ) => Some(LearnKind::Ham),
        _ => None,
    }
}

async fn learning_permit(state: &AppState) -> Option<(RwLockReadGuard<'_, ()>, String)> {
    let (guard, settings) = permit(state).await.ok()?;
    settings
        .rspamd_learn_on_move
        .then_some((guard, settings.rspamd_url))
}

/// Prépare un lot d'apprentissage en relisant les octets bruts sur la session
/// IMAP déjà sélectionnée et validée (avant le `MOVE`), si Rspamd est activé et que
/// le déplacement correspond à un signal spam/ham. Best-effort : une erreur ne
/// bloque jamais le déplacement.
pub async fn fetch_raw_for_learning(
    state: &AppState,
    selected: &mut SelectedMutation<'_>,
    account_id: &str,
    from_path: &str,
    to_path: &str,
    uids: &[u32],
) -> Option<(LearnKind, Vec<Vec<u8>>)> {
    if uids.is_empty() {
        return None;
    }
    let (guard, _) = learning_permit(state).await?;
    let from_role = state
        .store()
        .get_folder(account_id, from_path)
        .ok()
        .flatten()
        .map(|f| f.role);
    let to_role = state
        .store()
        .get_folder(account_id, to_path)
        .ok()
        .flatten()
        .map(|f| f.role);
    let kind = learn_direction(from_role, to_role)?;

    drop(guard);
    let mut raws = Vec::new();
    for &uid in uids.iter().take(MAX_LEARN_BATCH) {
        let (_guard, _) = learning_permit(state).await?;
        if let Ok(raw) = selected.fetch_raw(uid).await {
            if raw.len() <= MAX_SCORING_BYTES as usize {
                raws.push(raw);
            }
        }
    }
    if raws.is_empty() {
        None
    } else {
        Some((kind, raws))
    }
}

/// Lance l'apprentissage Rspamd en tâche de fond (sans jamais retarder la
/// réponse HTTP d'un déplacement).
pub fn spawn_learn(state: Arc<AppState>, kind: LearnKind, raws: Vec<Vec<u8>>) {
    if raws.is_empty() {
        return;
    }
    tokio::spawn(async move {
        let Ok(client) = http_client() else {
            return;
        };
        for raw in raws {
            let Some((_guard, url)) = learning_permit(&state).await else {
                break;
            };
            if let Err(error) = learn(&client, &url, kind, &raw).await {
                if error.is_transient() {
                    tracing::warn!(
                        url = %url,
                        kind = ?kind,
                        error = %error.message(),
                        "Rspamd injoignable pour l'apprentissage"
                    );
                    break;
                }
                tracing::debug!(
                    url = %url,
                    kind = ?kind,
                    error = %error.message(),
                    "apprentissage Rspamd ignoré"
                );
            }
        }
    });
}

/// `true` quand le verdict atteint le seuil de la configuration : un message
/// jamais noté (`None`) n'est jamais du spam.
pub fn is_spam(verdict_score: Option<f64>, threshold: f64) -> bool {
    verdict_score.is_some_and(|score| score >= threshold)
}

/// Symboles sécurité/phishing pertinents à conserver depuis la réponse
/// `/checkv2`. Triés pour un stockage et des tests déterministes.
fn extract_security_symbols(symbols: &HashMap<String, serde_json::Value>) -> Vec<String> {
    let mut kept: Vec<String> = symbols
        .keys()
        .filter(|name| is_security_symbol(name))
        .cloned()
        .collect();
    kept.sort();
    kept
}

fn is_security_symbol(name: &str) -> bool {
    name.contains("PHISH")
        || matches!(
            name,
            "DMARC_POLICY_REJECT"
                | "DMARC_POLICY_QUARANTINE"
                | "FORGED_SENDER"
                | "SPOOF_DISPLAY_NAME"
                | "SPOOF_REPLYTO"
                | "R_DKIM_REJECT"
                | "R_SPF_FAIL"
                | "URIBL_BLACK"
                | "SEM_URIBL"
                | "SURBL_MULTI"
                | "RSPAMD_URIBL"
        )
}

/// `true` quand les symboles Rspamd indiquent un phishing caractérisé :
/// - hit phishing direct (`*PHISH*`, `DMARC_POLICY_REJECT`)
/// - ou usurpation d'identité (`FORGED_SENDER`, `SPOOF_DISPLAY_NAME`,
///   `SPOOF_REPLYTO`) combinée à un échec d'authentification (`R_SPF_FAIL` ou
///   `R_DKIM_REJECT`).
pub fn is_phishing(symbols: &[String]) -> bool {
    if symbols
        .iter()
        .any(|s| s.contains("PHISH") || s == "DMARC_POLICY_REJECT")
    {
        return true;
    }
    let spoofed = symbols.iter().any(|s| {
        matches!(
            s.as_str(),
            "FORGED_SENDER" | "SPOOF_DISPLAY_NAME" | "SPOOF_REPLYTO"
        )
    });
    let auth_failed = symbols
        .iter()
        .any(|s| matches!(s.as_str(), "R_SPF_FAIL" | "R_DKIM_REJECT"));
    spoofed && auth_failed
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

/// Prépare les candidats à noter pour un dossier sans ouvrir de session IMAP.
fn candidates_for_folder(
    state: &AppState,
    config: &AccountConfig,
    settings: &DecisionConfig,
    folder_path: &str,
    uids: &[u32],
) -> Vec<Message> {
    if uids.is_empty() {
        return Vec::new();
    }
    let role = state
        .store()
        .get_folder(&config.id, folder_path)
        .ok()
        .flatten()
        .map(|folder| folder.role);
    if !is_scorable_folder(role, folder_path) {
        return Vec::new();
    }
    uids.iter()
        .filter_map(|uid| {
            let message = state
                .store()
                .get_message(&config.id, folder_path, *uid)
                .ok()
                .flatten()?;
            if message.spam_score.is_some() || message.size > MAX_SCORING_BYTES {
                return None;
            }
            if trusted(settings, &message) {
                return None;
            }
            Some(message)
        })
        .collect()
}

fn find_spam_folder(state: &AppState, account_id: &str) -> Option<String> {
    state
        .store()
        .list_folders(account_id)
        .ok()
        .and_then(|folders| {
            folders
                .into_iter()
                .find(|folder| folder.role == FolderRole::Spam)
                .map(|folder| folder.path)
        })
}

struct ScoringContext<'a> {
    state: &'a AppState,
    config: &'a AccountConfig,
    client: &'a reqwest::Client,
    spam_folder: Option<&'a str>,
}

fn trusted(settings: &DecisionConfig, message: &Message) -> bool {
    decision::is_trusted_sender(
        &message.from.email,
        &settings.trusted_senders,
        &settings.trusted_domains,
    )
}

enum ScoringOutcome {
    Complete,
    StopBatch,
    DiscardSession,
}

/// Une indisponibilité de Rspamd interrompt le lot sans invalider la veille IMAP.
async fn score_candidates_selected(
    ctx: &ScoringContext<'_>,
    session: &mut imap::ImapSession,
    folder_path: &str,
    to_score: Vec<Message>,
) -> ScoringOutcome {
    let ScoringContext {
        state,
        config,
        client,
        spam_folder,
    } = *ctx;
    for message in to_score {
        let uid = message.uid;
        let Ok((fetch_guard, initial)) = permit(state).await else {
            return ScoringOutcome::StopBatch;
        };
        if trusted(&initial, &message) {
            continue;
        }
        let raw = match imap::fetch_raw_selected(session, uid).await {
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
        drop(fetch_guard);
        let Ok((send_guard, settings)) = permit(state).await else {
            return ScoringOutcome::StopBatch;
        };
        if raw.len() > MAX_SCORING_BYTES as usize || trusted(&settings, &message) {
            continue;
        }
        let url = &settings.rspamd_url;
        let verdict = match check(client, url, &raw).await {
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
                    return ScoringOutcome::StopBatch;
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
        if let Err(error) = state.store().set_spam_verdict(
            &config.id,
            folder_path,
            uid,
            verdict.score,
            &verdict.action,
            &verdict.symbols,
        ) {
            tracing::debug!(
                account = %config.id,
                folder = folder_path,
                uid,
                error = %error,
                "score Rspamd non rangé"
            );
            continue;
        }
        let spam = is_spam(Some(verdict.score), settings.rspamd_threshold);
        let phishing = settings.rspamd_phishing_alerts && is_phishing(&verdict.symbols);
        if spam || phishing {
            record_rspamd_decision(state, &settings, &message, spam, phishing);
        }
        drop(send_guard);
        if spam && settings.rspamd_move_to_spam {
            if let Some(target_spam) = spam_folder {
                if target_spam != folder_path {
                    let Ok((_guard, current)) = permit(state).await else {
                        return ScoringOutcome::StopBatch;
                    };
                    if trusted(&current, &message)
                        || !current.rspamd_move_to_spam
                        || !is_spam(Some(verdict.score), current.rspamd_threshold)
                    {
                        continue;
                    }
                    match imap::mutate(
                        session,
                        state.store(),
                        &config.id,
                        folder_path,
                        Mutation::Move(&[uid], target_spam),
                        Some(message.uidvalidity),
                    )
                    .await
                    {
                        Ok(_) => {
                            tracing::info!(
                                account = %config.id,
                                folder = folder_path,
                                uid,
                                target = %target_spam,
                                score = verdict.score,
                                "message déplacé vers Spam par Rspamd"
                            );
                            if !session.select(folder_path).await.is_ok_and(|mailbox| {
                                mailbox.uid_validity == Some(message.uidvalidity)
                            }) {
                                return ScoringOutcome::DiscardSession;
                            }
                        }
                        Err(error) => {
                            tracing::warn!(
                                account = %config.id,
                                folder = folder_path,
                                uid,
                                target = %target_spam,
                                error = %error,
                                "déplacement Rspamd vers Spam impossible"
                            );
                            // La réconciliation peut avoir sélectionné Spam avant d'échouer.
                            return ScoringOutcome::DiscardSession;
                        }
                    }
                }
            }
        }
    }
    ScoringOutcome::Complete
}

/// Réutilise la session positionnée sur `folder_path`. Si la sélection n'est
/// plus garantie, retourne `false` pour imposer une reconnexion avant IDLE.
pub async fn score_new_uids_selected(
    state: &AppState,
    config: &AccountConfig,
    session: &mut imap::ImapSession,
    folder_path: &str,
    uids: &[u32],
) -> bool {
    if uids.is_empty() {
        return true;
    }
    let Ok(settings) = state.decision_config() else {
        return true;
    };
    if !settings.rspamd_enabled {
        return true;
    }
    let to_score = candidates_for_folder(state, config, &settings, folder_path, uids);
    if to_score.is_empty() {
        return true;
    }
    let spam_folder = find_spam_folder(state, &config.id);
    let Ok(client) = http_client() else {
        return true;
    };
    let ctx = ScoringContext {
        state,
        config,
        client: &client,
        spam_folder: spam_folder.as_deref(),
    };
    let scoring = score_candidates_selected(&ctx, session, folder_path, to_score);
    match tokio::time::timeout(SCORING_BATCH_TIMEOUT, scoring).await {
        Ok(ScoringOutcome::DiscardSession) => false,
        Ok(_) => true,
        Err(_) => {
            tracing::debug!(account = %config.id, folder = folder_path, "scoring Rspamd expiré");
            false
        }
    }
}

/// Note les messages insérés sur plusieurs dossiers d'un compte en n'ouvrant au
/// plus **qu'une seule** session IMAP (et zéro si aucun candidat n'est à noter).
pub async fn score_folders_batch(
    state: &AppState,
    config: &AccountConfig,
    folders: &[(String, Vec<u32>)],
) {
    if folders.is_empty() {
        return;
    }
    let Ok(settings) = state.decision_config() else {
        return;
    };
    if !settings.rspamd_enabled {
        return;
    }
    let mut batches: Vec<(&str, Vec<Message>)> = Vec::new();
    for (folder_path, uids) in folders {
        let to_score = candidates_for_folder(state, config, &settings, folder_path, uids);
        if !to_score.is_empty() {
            batches.push((folder_path.as_str(), to_score));
        }
    }
    if batches.is_empty() {
        return;
    }
    let spam_folder = find_spam_folder(state, &config.id);
    let Ok(client) = http_client() else {
        return;
    };
    let ctx = ScoringContext {
        state,
        config,
        client: &client,
        spam_folder: spam_folder.as_deref(),
    };
    let scoring = async {
        let Ok((guard, _)) = permit(state).await else {
            return;
        };
        let mut session = match imap::connect_with(config, state.tls()).await {
            Ok(session) => session,
            Err(error) => {
                tracing::debug!(account = %config.id, error = %error, "session de scoring indisponible");
                return;
            }
        };
        drop(guard);
        for (folder_path, to_score) in batches {
            let Ok((guard, _)) = permit(state).await else {
                break;
            };
            if let Err(error) = session.select(folder_path).await {
                tracing::debug!(
                    account = %config.id,
                    folder = folder_path,
                    error = %error,
                    "dossier inaccessible pour le scoring"
                );
                continue;
            }
            drop(guard);
            match score_candidates_selected(&ctx, &mut session, folder_path, to_score).await {
                ScoringOutcome::Complete => (),
                ScoringOutcome::StopBatch => break,
                ScoringOutcome::DiscardSession => return,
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
        tracing::debug!(account = %config.id, "scoring Rspamd expiré");
    }
}

/// Note les messages nouvellement insérés via un unique `SELECT` (`BODY.PEEK[]`, sans `\Seen`).
/// Enregistre immédiatement une décision `"phishing"` en base si les symboles Rspamd l'indiquent.
pub async fn score_new_uids(
    state: &AppState,
    config: &AccountConfig,
    folder_path: &str,
    uids: &[u32],
) {
    if uids.is_empty() {
        return;
    }
    score_folders_batch(state, config, &[(folder_path.to_string(), uids.to_vec())]).await;
}

/// Enregistre ou élève une décision Rspamd (`category = "spam"` et/ou `security = "phishing"`).
fn record_rspamd_decision(
    state: &AppState,
    settings: &DecisionConfig,
    message: &Message,
    spam: bool,
    phishing: bool,
) {
    let mut decision = match state
        .store()
        .get_decision(&message.account_id, &message.folder_path, message.uid)
        .ok()
        .flatten()
    {
        Some(mut existing) => {
            if spam {
                existing.category = "spam".to_string();
                existing.category_conf = existing.category_conf.max(RSPAMD_PHISHING_CONF);
                existing.source = "rspamd".to_string();
            }
            if phishing {
                existing.security = "phishing".to_string();
                existing.security_conf = existing.security_conf.max(RSPAMD_PHISHING_CONF);
            }
            existing
        }
        None => MailDecision {
            account_id: message.account_id.clone(),
            folder_path: message.folder_path.clone(),
            uid: message.uid,
            message_id: message.message_id.clone(),
            content_hash: String::new(),
            schema_version: decision::TRIAGE_SCHEMA_VERSION,
            model: "rspamd".to_string(),
            description: None,
            category: if spam {
                "spam".to_string()
            } else {
                "info".to_string()
            },
            category_conf: RSPAMD_PHISHING_CONF,
            category_probs: HashMap::new(),
            urgency: 0.0,
            needs_reply: 0.0,
            has_task: 0.0,
            has_event: 0.0,
            security: if phishing {
                "phishing".to_string()
            } else {
                "safe".to_string()
            },
            security_conf: if phishing { RSPAMD_PHISHING_CONF } else { 1.0 },
            cleanup_score: if spam { 1.0 } else { 0.0 },
            assignee: None,
            assignee_conf: None,
            totp_code: None,
            totp_service: None,
            suggested_folder: None,
            suggested_folder_conf: None,
            decided_at: Utc::now().timestamp(),
            source: "rspamd".to_string(),
        },
    };
    decision::apply_trust_rules(settings, &message.from.email, &mut decision);
    if let Err(error) = state.store().upsert_decision(&decision) {
        tracing::debug!(
            account = %message.account_id,
            uid = message.uid,
            error = %error,
            "décision Rspamd non enregistrée"
        );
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
            spam_symbols: Vec::new(),
            attachments: Vec::new(),
        }
    }

    #[test]
    fn controller_url_remaps_default_rspamd_port() {
        assert_eq!(
            controller_url("http://127.0.0.1:11333"),
            "http://127.0.0.1:11334"
        );
        assert_eq!(
            controller_url("http://127.0.0.1:11333/"),
            "http://127.0.0.1:11334"
        );
        assert_eq!(
            controller_url("http://127.0.0.1:19999"),
            "http://127.0.0.1:19999"
        );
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
    fn is_phishing_detects_direct_and_combined_signals() {
        assert!(!is_phishing(&[]));
        assert!(!is_phishing(&["FORGED_SENDER".to_string()]));
        assert!(!is_phishing(&["R_SPF_FAIL".to_string()]));
        assert!(is_phishing(&["PHISHING".to_string()]));
        assert!(is_phishing(&["PHISHED_OPENPHISH".to_string()]));
        assert!(is_phishing(&["DMARC_POLICY_REJECT".to_string()]));
        assert!(is_phishing(&[
            "FORGED_SENDER".to_string(),
            "R_SPF_FAIL".to_string(),
        ]));
        assert!(is_phishing(&[
            "SPOOF_DISPLAY_NAME".to_string(),
            "R_DKIM_REJECT".to_string(),
        ]));
    }

    #[test]
    fn learn_direction_covers_spam_and_ham_moves() {
        assert_eq!(
            learn_direction(Some(FolderRole::Inbox), Some(FolderRole::Spam)),
            Some(LearnKind::Spam)
        );
        assert_eq!(
            learn_direction(Some(FolderRole::Spam), Some(FolderRole::Inbox)),
            Some(LearnKind::Ham)
        );
        assert_eq!(
            learn_direction(Some(FolderRole::Spam), Some(FolderRole::Archive)),
            Some(LearnKind::Ham)
        );
        // Supprimer un spam vers la corbeille n'est pas un signal ham.
        assert_eq!(
            learn_direction(Some(FolderRole::Spam), Some(FolderRole::Trash)),
            None
        );
        assert_eq!(
            learn_direction(Some(FolderRole::Inbox), Some(FolderRole::Archive)),
            None
        );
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

    /// Le démon Rspamd simulé : `/checkv2`, `/learnspam`, `/learnham`.
    async fn start_mock(
        score: f64,
        action: &'static str,
    ) -> (String, Arc<AtomicUsize>, CapturedHeaders) {
        let hits = Arc::new(AtomicUsize::new(0));
        let captured: CapturedHeaders = Arc::new(Mutex::new(Vec::new()));
        let router =
            Router::new()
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
                                "symbols": {
                                    "R_SPF_ALLOW": {"score": 0.0},
                                    "PHISHING": {"score": 4.0},
                                    "DMARC_POLICY_REJECT": {"score": 2.0}
                                },
                            }))
                        },
                    ),
                )
                .route(
                    "/learnspam",
                    post(
                        |AxumState((counter, _)): AxumState<(
                            Arc<AtomicUsize>,
                            CapturedHeaders,
                        )>| async move {
                            counter.fetch_add(1, Ordering::SeqCst);
                            StatusCode::OK
                        },
                    ),
                )
                .route(
                    "/learnham",
                    post(
                        |AxumState((counter, _)): AxumState<(
                            Arc<AtomicUsize>,
                            CapturedHeaders,
                        )>| async move {
                            counter.fetch_add(1, Ordering::SeqCst);
                            StatusCode::OK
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
    async fn le_verdict_checkv2_est_lu_avec_ses_en_tetes_et_symboles() {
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
                symbols: vec!["DMARC_POLICY_REJECT".to_string(), "PHISHING".to_string()],
            }
        );
        assert!(is_phishing(&verdict.symbols));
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

        // Apprentissage spam et ham.
        learn(&client, &url, LearnKind::Spam, raw.as_bytes())
            .await
            .expect("learnspam");
        learn(&client, &url, LearnKind::Ham, raw.as_bytes())
            .await
            .expect("learnham");
        assert_eq!(hits.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn apprentissage_attend_le_store_et_refuse_sans_consentement() {
        let directory = tempfile::tempdir().expect("répertoire temporaire");
        let state = AppState::open_with(
            directory.path(),
            Default::default(),
            Default::default(),
            crate::secrets::SecretBackend::File,
        )
        .await
        .expect("état");
        let writer = state.rspamd_gate.write().await;
        let pending = learning_permit(&state);
        tokio::pin!(pending);
        tokio::select! {
            biased;
            _ = &mut pending => panic!("lecture pendant une modification du consentement"),
            _ = std::future::ready(()) => {}
        }
        drop(writer);
        assert!(pending.await.is_none());
    }

    #[tokio::test]
    async fn apprentissage_ne_transmet_pas_le_brut_apres_redirection() {
        let router = Router::new()
            .route(
                "/learnspam",
                post(|| async { axum::response::Redirect::temporary("/cible") }),
            )
            .route("/cible", post(|| async { StatusCode::OK }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("écoute");
        let address = listener.local_addr().expect("adresse");
        tokio::spawn(async move {
            axum::serve(listener, router).await.expect("serveur");
        });
        let client = http_client().expect("client");
        let error = learn(
            &client,
            &format!("http://{address}"),
            LearnKind::Spam,
            b"mail",
        )
        .await
        .expect_err("redirection refusée");
        assert!(error.message().contains("307"));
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
