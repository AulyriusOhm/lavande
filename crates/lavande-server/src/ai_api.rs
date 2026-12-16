//! `/api/ai/*` : l'IA centralisée de la Phase 4c — le résumé, l'analyse d'un
//! mail, la description et la rédaction de réponse, plus les états que le front
//! gardait sur le poste (extractions, choix du mode Nettoyage, expéditeurs
//! protégés) et les compteurs d'usage du modèle.
//!
//! Les moteurs restent ceux de la Phase 4b (`crate::ai`) : ces routes ne font
//! que rassembler leurs entrées depuis `mail.db` et le cache d'agenda, ranger
//! leurs sorties dans `server.db` et publier les événements SSE. Aucun prompt
//! n'est écrit ici.
//!
//! Ce que le serveur ignore volontairement : le mode démo du front (les moteurs
//! reçoivent des mails réels ou rien). Les suggestions de tâches et de rendez-vous
//! (`suggest_tasks`, `suggest_events`) ne sont pas branchées non plus : elles
//! appartiennent au lot des workers (4c-2), qui publiera `planning-updated`.
//!
//! Ce module est aussi l'atelier de ce lot-là : `scoped_mails`, `summary_config`,
//! `decision_config`, `decision_ready`, `agenda_events`, `ExtractionCache` et
//! `publish` sont publics pour que les workers assemblent leurs entrées et
//! écrivent leurs caches exactement comme ces routes, sans les recopier.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::Local;
use serde::Deserialize;
use serde_json::{json, Value};

use lavande_mail::ics::ExternalEvent;
use lavande_mail::model::{Address, FolderRole, Message};
use lavande_mail::store::Store;
use lavande_mail::MailDecision;
use lavande_mail_api::decision::DecisionConfig;
use lavande_mail_api::error::ApiError;
use lavande_mail_api::events::Event;

use crate::ai::summary::MAX_MAILS;
use crate::ai::triage::{decision_mail_key, extract_auth_link};
use crate::ai::{
    agenda_lines, analyse_mail, compose_reply, current_period, fingerprint, generate_summary,
    llm_description, summary_scope, summary_signature, token_usage, AnalyseInput, AnalyseOptions,
    AnalyseResult, AnalyseSource, CalendarEvent, ComposeInput, ComposeSections,
    DescriptionMailInput, LlmExtraction, LlmExtractionStore, MailSource, SummaryConfig,
    SummaryHybridOptions, SummaryMailInput, SummaryPeriodId, SummaryResult, SummarySource,
    ALL_ACCOUNTS,
};
use crate::db::{now_millis, now_seconds, store_error, AgendaCacheRow, ServerDb};
use crate::state::ServerState;

/// Dossier lu quand le serveur n'annonce aucun rôle `inbox` : le même repli que
/// le résumé du widget.
const DEFAULT_INBOX: &str = "INBOX";

/// États d'un choix du mode Nettoyage, ceux du front : `CleanupReview.action`.
const CLEANUP_ACTIONS: [&str; 3] = ["kept", "trashed", "archived"];

/// Clé du compteur d'usage dans `ai_stats`.
const USAGE_STAT_KEY: &str = "llm_usage";

pub fn router() -> Router<Arc<ServerState>> {
    Router::new()
        .route("/api/ai/summary", get(summary).post(regenerate_summary))
        .route("/api/ai/analyse", get(cached_analyse).post(analyse))
        .route("/api/ai/assist", post(assist))
        .route("/api/ai/description", post(description))
        .route("/api/ai/stats", get(stats))
        .route(
            "/api/ai/cleanup/reviews",
            get(cleanup_reviews)
                .post(put_cleanup_review)
                .delete(delete_cleanup_review),
        )
        .route(
            "/api/ai/cleanup/protected-senders",
            get(protected_senders).put(put_protected_sender),
        )
}

// --- résumé ---------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummaryQuery {
    #[serde(default)]
    account: Option<String>,
    #[serde(default)]
    period: Option<String>,
}

/// Corps du `POST` : `force` refait la passe même si le cache est valide, comme
/// le bouton « Régénérer » du front.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SummaryBody {
    #[serde(default)]
    account: Option<String>,
    #[serde(default)]
    period: Option<String>,
    #[serde(default)]
    force: bool,
    #[serde(default)]
    context: Option<String>,
}

/// Le résumé de la période courante, tel que le cache le garde. Une signature
/// identique rend le résumé enregistré sans rappeler le modèle.
async fn summary(
    State(state): State<Arc<ServerState>>,
    Query(query): Query<SummaryQuery>,
) -> Result<Json<Value>, ApiError> {
    let result = summarize(
        &state,
        query.account.as_deref(),
        query.period.as_deref(),
        false,
        "",
    )
    .await?;
    Ok(Json(serde_json::to_value(result).map_err(serialize_error)?))
}

async fn regenerate_summary(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<SummaryBody>,
) -> Result<Json<Value>, ApiError> {
    let result = summarize(
        &state,
        body.account.as_deref(),
        body.period.as_deref(),
        body.force,
        body.context.as_deref().unwrap_or_default(),
    )
    .await?;
    Ok(Json(serde_json::to_value(result).map_err(serialize_error)?))
}

/// Résumé d'une portée et de la période courante, cache compris. Public parce
/// que c'est aussi le point d'entrée d'un worker de la Phase 4c-2 (un passage
/// périodique n'a pas de requête HTTP à portée de main).
pub async fn summarize(
    state: &ServerState,
    account: Option<&str>,
    period: Option<&str>,
    force: bool,
    context: &str,
) -> Result<SummaryResult, ApiError> {
    let config = summary_config(state);
    let now = Local::now();
    let current = current_period(&config, now);
    if let Some(requested) = period.filter(|value| !value.trim().is_empty()) {
        let requested = requested_period(requested)?;
        if requested != current.id {
            return Err(ApiError::bad_request(
                "config",
                format!(
                    "période « {} » hors de la fenêtre courante (« {} ») : le serveur ne résume que la plage en cours",
                    period_key(requested),
                    period_key(current.id)
                ),
            ));
        }
    }
    let scope = summary_scope(account);
    let (mails, decisions) = scoped_mails(state, account)?;
    let decision_config = decision_config(state);
    let decision_ready = decision_ready(state, &decision_config).await || !decisions.is_empty();
    let signature = summary_signature_of(&mails, &config, &decisions, decision_ready);

    if !force {
        if let Some(row) = state
            .db
            .summary(&scope, period_key(current.id))
            .map_err(store_error)?
        {
            if row.signature == signature {
                return serde_json::from_str(&row.payload).map_err(|error| {
                    ApiError::internal("store", format!("résumé en cache illisible : {error}"))
                });
            }
        }
    }

    let cache = ExtractionCache::new(&state.db);
    let options = SummaryHybridOptions {
        hybrid: true,
        decision_ready,
        decisions: &decisions,
        thresholds: decision_config.thresholds.clone(),
        custom_categories: &decision_config.custom_categories,
        trusted_senders: &decision_config.trusted_senders,
        trusted_domains: &decision_config.trusted_domains,
        llm_cache: Some(&cache),
        force,
        on_partial: None,
    };
    let effective_context = if context.trim().is_empty() {
        team_context_from_prefs(state, account)
    } else {
        context.to_string()
    };
    let result = generate_summary(
        &state.mail,
        &config,
        &mails,
        now,
        &effective_context,
        Some(&options),
    )
    .await;

    // Un repli n'est pas mis en cache : il ne dépend d'aucun appel au modèle, et
    // le figer rendrait un résumé périmé dès que le LLM redevient disponible.
    if matches!(result.source, SummarySource::Hybrid | SummarySource::Llm) {
        let payload = serde_json::to_string(&result).map_err(serialize_error)?;
        state
            .db
            .put_summary(
                &scope,
                period_key(result.period.id),
                &signature,
                &payload,
                now_millis(),
            )
            .map_err(store_error)?;
        publish(state, "summary-updated");
    }
    if cache.written() {
        publish(state, "decision-updated");
    }
    Ok(result)
}

/// Signature du résumé : celle des mails, plus le nombre de décisions quand une
/// couche Système 1 existe — exactement la clé de cache du front, pour qu'un
/// changement de triage invalide le résumé des deux côtés.
fn summary_signature_of(
    mails: &[SummaryMailInput],
    config: &SummaryConfig,
    decisions: &[MailDecision],
    decision_ready: bool,
) -> String {
    let base = summary_signature(mails, Some(config));
    if decision_ready {
        return format!("{base}:d{}", decisions.len());
    }
    format!("{base}:no-dec")
}

/// Réglages du résumé : ceux du document de préférences — c'est là que vit le
/// consentement explicite à l'analyse du contenu par le modèle — et les défauts
/// du moteur quand le client n'a rien écrit.
pub fn summary_config(state: &ServerState) -> SummaryConfig {
    let stored = match state.db.prefs() {
        Ok(document) => document,
        Err(error) => {
            tracing::warn!(%error, "préférences illisibles, réglages de résumé par défaut");
            return SummaryConfig::default();
        }
    };
    let Some(stored) = stored else {
        return SummaryConfig::default();
    };
    let document: Value = match serde_json::from_str(&stored) {
        Ok(document) => document,
        Err(error) => {
            tracing::warn!(%error, "préférences illisibles, réglages de résumé par défaut");
            return SummaryConfig::default();
        }
    };
    let Some(section) = document.get("summary") else {
        return SummaryConfig::default();
    };
    serde_json::from_value(section.clone()).unwrap_or_else(|error| {
        tracing::warn!(%error, "réglages de résumé illisibles, défauts appliqués");
        SummaryConfig::default()
    })
}

/// La configuration du triage, ou ses défauts quand `decision.json` est absent :
/// un résumé sans couche Système 1 reste possible (le LLM travaille seul).
pub fn decision_config(state: &ServerState) -> DecisionConfig {
    state.mail.decision_config().unwrap_or_else(|error| {
        tracing::warn!(
            error = error.message(),
            "decision.json illisible, réglages de décision par défaut"
        );
        DecisionConfig::default()
    })
}

/// Miroir de `decisionReady` : un modèle de décision configuré et de quoi
/// l'appeler. Les décisions déjà en base restent exploitables sans lui, d'où le
/// `||` de l'appelant.
pub async fn decision_ready(state: &ServerState, config: &DecisionConfig) -> bool {
    let has_api_key = state.mail.decision_api_key().await.ok().flatten().is_some();
    config.is_ready(has_api_key)
}

fn requested_period(value: &str) -> Result<SummaryPeriodId, ApiError> {
    match value.trim() {
        "morning" => Ok(SummaryPeriodId::Morning),
        "midday" => Ok(SummaryPeriodId::Midday),
        "evening" => Ok(SummaryPeriodId::Evening),
        "rolling" => Ok(SummaryPeriodId::Rolling),
        other => Err(ApiError::bad_request(
            "config",
            format!("période inconnue : « {other} » (morning, midday, evening, rolling)"),
        )),
    }
}

fn period_key(id: SummaryPeriodId) -> &'static str {
    match id {
        SummaryPeriodId::Morning => "morning",
        SummaryPeriodId::Midday => "midday",
        SummaryPeriodId::Evening => "evening",
        SummaryPeriodId::Rolling => "rolling",
    }
}

/// Mails du périmètre — une boîte, ou toutes — et leurs décisions Système 1. Une
/// seule boîte par compte : sa `inbox`, celle que le widget et la veille IDLE
/// lisent déjà.
/// Lit le bloc `CONTEXTE UTILISATEUR` depuis `prefs.teamContext` (même format
/// que `src/lib/team.ts`), afin que les workers serveur et le résumé disposent
/// toujours de l'identité, du rôle et de l'équipe de l'utilisateur.
pub fn team_context_from_prefs(state: &ServerState, account: Option<&str>) -> String {
    let Ok(Some(stored)) = state.db.prefs() else {
        return String::new();
    };
    let Ok(document) = serde_json::from_str::<Value>(&stored) else {
        return String::new();
    };
    let Some(map) = document.get("teamContext").and_then(Value::as_object) else {
        return String::new();
    };
    let scope = account.map(str::trim).filter(|id| !id.is_empty());
    let entries: Vec<&Value> = match scope {
        Some(id) if id != ALL_ACCOUNTS => map.get(id).into_iter().collect(),
        _ => map.values().collect(),
    };
    entries
        .into_iter()
        .filter_map(format_team_block)
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn format_team_block(entry: &Value) -> Option<String> {
    let obj = entry.as_object()?;
    let text = |key: &str| {
        obj.get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    let mut lines = Vec::new();
    if let Some(identity) = text("identity") {
        lines.push(format!("Identité : {identity}"));
    }
    if let Some(role) = text("role") {
        lines.push(format!("Rôle : {role}"));
    }
    if let Some(context) = text("context") {
        lines.push(format!("Contexte : {context}"));
    }
    if let Some(members) = obj.get("members").and_then(Value::as_array) {
        let formatted: Vec<String> = members
            .iter()
            .filter_map(|member| {
                let m = member.as_object()?;
                let name = m.get("name")?.as_str()?.trim();
                if name.is_empty() {
                    return None;
                }
                let scope = m
                    .get("scope")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                Some(if scope.is_empty() {
                    format!("- {name}")
                } else {
                    format!("- {name} — {scope}")
                })
            })
            .collect();
        if !formatted.is_empty() {
            lines.push(format!("Équipe :\n{}", formatted.join("\n")));
        }
    }
    if lines.is_empty() {
        return None;
    }
    Some(format!(
        "CONTEXTE UTILISATEUR (fiable, fourni par l'utilisateur)\n{}",
        lines.join("\n")
    ))
}

fn shared_mailboxes_from_prefs(state: &ServerState) -> HashSet<String> {
    let Ok(Some(stored)) = state.db.prefs() else {
        return HashSet::new();
    };
    let Ok(document) = serde_json::from_str::<Value>(&stored) else {
        return HashSet::new();
    };
    let Some(map) = document.get("teamContext").and_then(Value::as_object) else {
        return HashSet::new();
    };
    map.iter()
        .filter_map(|(id, entry)| {
            entry
                .get("sharedMailbox")
                .and_then(Value::as_bool)
                .filter(|&flag| flag)
                .map(|_| id.clone())
        })
        .collect()
}

/// Dossiers fusionnés activés par compte (`prefs.mergedFolders`).
/// Seules les entrées `enabled: true` avec au moins un dossier sont retenues.
fn merged_folders_from_prefs(state: &ServerState) -> HashMap<String, Vec<String>> {
    let Ok(Some(stored)) = state.db.prefs() else {
        return HashMap::new();
    };
    let Ok(document) = serde_json::from_str::<Value>(&stored) else {
        return HashMap::new();
    };
    let Some(map) = document.get("mergedFolders").and_then(Value::as_object) else {
        return HashMap::new();
    };
    let mut result = HashMap::new();
    for (id, entry) in map {
        let enabled = entry
            .get("enabled")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        if !enabled {
            continue;
        }
        let Some(list) = entry.get("folders").and_then(Value::as_array) else {
            continue;
        };
        let mut seen = HashSet::new();
        let folders: Vec<String> = list
            .iter()
            .filter_map(Value::as_str)
            .map(str::trim)
            .filter(|path| !path.is_empty() && seen.insert((*path).to_string()))
            .map(str::to_string)
            .collect();
        if !folders.is_empty() {
            result.insert(id.clone(), folders);
        }
    }
    result
}

pub fn scoped_mails(
    state: &ServerState,
    account: Option<&str>,
) -> Result<(Vec<SummaryMailInput>, Vec<MailDecision>), ApiError> {
    let store = state.mail.store();
    let accounts = store
        .list_accounts()
        .map_err(|error| ApiError::internal("store", format!("comptes illisibles : {error}")))?;
    let shared_mailboxes = shared_mailboxes_from_prefs(state);
    let merged_folders = merged_folders_from_prefs(state);
    let scope = account.map(str::trim).filter(|id| !id.is_empty());
    let selected: Vec<&(String, String, String)> = match scope {
        Some(id) if id != ALL_ACCOUNTS => {
            let matching: Vec<&(String, String, String)> = accounts
                .iter()
                .filter(|(account, _, _)| account == id)
                .collect();
            if matching.is_empty() {
                return Err(unknown_account(id));
            }
            matching
        }
        _ => accounts.iter().collect(),
    };
    let mut mails = Vec::new();
    let mut decisions = Vec::new();
    for (id, _, account_email) in selected {
        let folders = summary_folders(state, store, id, &merged_folders)?;
        let shared = shared_mailboxes.contains(id);
        let mut account_mails = Vec::new();
        for folder in folders {
            let messages = store
                .messages_in_folder(id, &folder, MAX_MAILS as i64, 0)
                .map_err(|error| {
                    ApiError::internal(
                        "store",
                        format!("mails de « {id}/{folder} » illisibles : {error}"),
                    )
                })?;
            for message in &messages {
                if let Some(decision) =
                    store
                        .get_decision(id, &folder, message.uid)
                        .map_err(|error| {
                            ApiError::internal(
                                "store",
                                format!(
                                    "décision de « {id}/{folder}/{} » illisible : {error}",
                                    message.uid
                                ),
                            )
                        })?
                {
                    decisions.push(decision);
                }
                account_mails.push(summary_mail_for(
                    message,
                    Some(account_email.as_str()),
                    shared,
                ));
            }
        }
        account_mails.sort_by_key(|a| std::cmp::Reverse(a.timestamp));
        account_mails.truncate(MAX_MAILS);
        mails.extend(account_mails);
    }
    mails.sort_by_key(|a| std::cmp::Reverse(a.timestamp));
    Ok((mails, decisions))
}

/// Dossiers analysés par le résumé IA pour un compte :
/// 1. Sélection explicite `ai_folders` du compte (si définie) ;
/// 2. Sinon les dossiers du dossier fusionné activé (`prefs.mergedFolders`) ;
/// 3. Sinon tous les dossiers entrants (`Inbox` + `Other`, hors Envoyés,
///    Brouillons, Corbeille, Spam et Archives).
fn summary_folders(
    state: &ServerState,
    store: &Store,
    account_id: &str,
    merged: &HashMap<String, Vec<String>>,
) -> Result<Vec<String>, ApiError> {
    let known = store.list_folders(account_id).map_err(|error| {
        ApiError::internal(
            "store",
            format!("dossiers de « {account_id} » illisibles : {error}"),
        )
    })?;
    let known_paths: HashSet<&str> = known.iter().map(|folder| folder.path.as_str()).collect();

    if let Some(configured) = state.mail.ai_folders(account_id).ok().flatten() {
        if known_paths.is_empty() {
            return Ok(configured);
        }
        return Ok(configured
            .into_iter()
            .filter(|path| known_paths.contains(path.as_str()))
            .collect());
    }

    if let Some(merged_paths) = merged.get(account_id) {
        let filtered: Vec<String> = if known_paths.is_empty() {
            merged_paths.clone()
        } else {
            merged_paths
                .iter()
                .filter(|path| known_paths.contains(path.as_str()))
                .cloned()
                .collect()
        };
        if !filtered.is_empty() {
            return Ok(filtered);
        }
    }

    let incoming: Vec<String> = known
        .iter()
        .filter(|folder| matches!(folder.role, FolderRole::Inbox | FolderRole::Other))
        .map(|folder| folder.path.clone())
        .collect();
    if !incoming.is_empty() {
        return Ok(incoming);
    }
    Ok(vec![DEFAULT_INBOX.to_string()])
}

fn join_addresses(list: &[lavande_mail::Address]) -> Option<String> {
    let joined: Vec<&str> = list
        .iter()
        .map(|addr| addr.email.trim())
        .filter(|email| !email.is_empty())
        .collect();
    (!joined.is_empty()).then(|| joined.join(", "))
}

/// Entrée minimale du moteur : expéditeur, destinataires, objet, aperçu et
/// horodatage. L'`id` est la clé multi-appareils (`accountId:dossier:uid`).
pub fn summary_mail(message: &Message) -> SummaryMailInput {
    summary_mail_for(message, None, false)
}

pub fn summary_mail_for(
    message: &Message,
    account_email: Option<&str>,
    shared_mailbox: bool,
) -> SummaryMailInput {
    SummaryMailInput {
        id: decision_mail_key(&message.account_id, &message.folder_path, message.uid),
        from: sender_name(&message.from),
        email: Some(message.from.email.clone()),
        subject: message.subject.clone(),
        snippet: message.preview.clone(),
        timestamp: message
            .date
            .map(|date| date.timestamp_millis())
            .unwrap_or_default(),
        message_id: message.message_id.clone(),
        source: Some(MailSource {
            account_id: message.account_id.clone(),
            folder_path: message.folder_path.clone(),
            uid: message.uid,
        }),
        has_auth_link: extract_auth_link(&message.preview)
            .is_some()
            .then_some(true),
        unread: message.flags.unread,
        to: join_addresses(&message.to),
        cc: join_addresses(&message.cc),
        account_email: account_email
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string),
        shared_mailbox: shared_mailbox.then_some(true),
    }
}

// --- analyse --------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnalyseRequest {
    #[serde(default)]
    account: String,
    #[serde(default)]
    folder: String,
    #[serde(default)]
    uid: Option<u32>,
    #[serde(default)]
    team: Option<String>,
    #[serde(default)]
    style: Option<String>,
    /// Fil de conversation fourni par le client, qui seul sait quels mails il
    /// affiche ; vide, le modèle ne voit que le message ouvert.
    #[serde(default)]
    conversation: Option<String>,
}

struct AnalyseDemand {
    account: String,
    folder: String,
    uid: u32,
    team: Option<String>,
    style: Option<String>,
    conversation: String,
}

impl AnalyseRequest {
    fn checked(self) -> Result<AnalyseDemand, ApiError> {
        let account = self.account.trim().to_string();
        let folder = self.folder.trim().to_string();
        if account.is_empty() || folder.is_empty() {
            return Err(ApiError::bad_request(
                "config",
                "il manque « account » ou « folder »",
            ));
        }
        let Some(uid) = self.uid else {
            return Err(ApiError::bad_request("config", "il manque « uid »"));
        };
        Ok(AnalyseDemand {
            account,
            folder,
            uid,
            team: self.team,
            style: self.style,
            conversation: self.conversation.unwrap_or_default(),
        })
    }
}

/// Ce que l'analyse d'un mail demande : son entrée validée, l'agenda du cache et
/// sa décision Système 1.
struct AnalyseContext {
    input: AnalyseInput,
    events: Vec<CalendarEvent>,
    decision: Option<MailDecision>,
    /// Clé de cache du front : le mail, son contenu et les options retenues.
    key: String,
}

/// Analyse à la demande : le mail, l'agenda du cache et la décision Système 1
/// sont relus maintenant, puis le moteur de la Phase 4b fait le reste.
async fn analyse(
    State(state): State<Arc<ServerState>>,
    Json(request): Json<AnalyseRequest>,
) -> Result<Json<Value>, ApiError> {
    let demand = request.checked()?;
    let context = analyse_context(&state, &demand)?;
    // Les seuils du triage réglé par l'utilisateur : c'est eux qui décident si le
    // mail porte un avertissement d'injection de prompt.
    let thresholds = decision_config(&state).thresholds;
    let result = analyse_mail(
        &state.mail,
        &context.input,
        &context.events,
        AnalyseOptions {
            team: demand.team.as_deref(),
            style: demand.style.as_deref(),
            decision: context.decision.as_ref(),
            thresholds: Some(&thresholds),
        },
    )
    .await;
    // Un repli local n'est pas gardé : sans appel au modèle, il ne coûte rien à
    // recalculer, et le cacher figerait une analyse vide après un échec réseau.
    if result.source == AnalyseSource::Llm {
        let payload = serde_json::to_string(&result).map_err(serialize_error)?;
        state
            .db
            .put_cached_analyse(&context.key, &payload, now_millis())
            .map_err(store_error)?;
    }
    Ok(Json(serde_json::to_value(result).map_err(serialize_error)?))
}

/// Analyse déjà calculée pour ce mail et ces options ; `404` quand rien n'est en
/// cache ou quand le mail a changé depuis.
async fn cached_analyse(
    State(state): State<Arc<ServerState>>,
    Query(request): Query<AnalyseRequest>,
) -> Result<Json<Value>, ApiError> {
    let demand = request.checked()?;
    let context = analyse_context(&state, &demand)?;
    let payload = state
        .db
        .cached_analyse(&context.key)
        .map_err(store_error)?
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "config",
                format!(
                    "aucune analyse en cache pour « {}/{}/{} »",
                    demand.account, demand.folder, demand.uid
                ),
            )
        })?;
    let result: AnalyseResult = serde_json::from_str(&payload)
        .map_err(|error| ApiError::internal("store", format!("analyse illisible : {error}")))?;
    Ok(Json(serde_json::to_value(result).map_err(serialize_error)?))
}

fn analyse_context(
    state: &ServerState,
    demand: &AnalyseDemand,
) -> Result<AnalyseContext, ApiError> {
    let store = state.mail.store();
    let message = store
        .get_message(&demand.account, &demand.folder, demand.uid)
        .map_err(|error| ApiError::internal("store", format!("mail illisible : {error}")))?
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "config",
                format!(
                    "mail inconnu : « {}/{}/{} »",
                    demand.account, demand.folder, demand.uid
                ),
            )
        })?;
    let events = agenda_events(state)?;
    let input = AnalyseInput {
        mail_id: decision_mail_key(&message.account_id, &message.folder_path, message.uid),
        from: address_label(&message.from),
        subject: message.subject.clone(),
        body: message
            .body_text
            .clone()
            .unwrap_or_else(|| message.preview.clone()),
        conversation: demand.conversation.clone(),
    };
    let key = analyse_cache_key(
        &input,
        &agenda_lines(&events, now_millis()),
        demand.team.as_deref(),
        demand.style.as_deref(),
    );
    let decision = store
        .get_decision(&demand.account, &demand.folder, demand.uid)
        .map_err(|error| {
            ApiError::internal("store", format!("décision du mail illisible : {error}"))
        })?;
    Ok(AnalyseContext {
        input,
        events,
        decision,
        key,
    })
}

/// Miroir d'`analyseCacheKey` du front : mêmes données, même empreinte, donc une
/// analyse faite sur le poste et une faite ici tombent sur la même clé.
fn analyse_cache_key(
    input: &AnalyseInput,
    agenda: &[String],
    team: Option<&str>,
    style: Option<&str>,
) -> String {
    let seed = [
        input.body.clone(),
        input.conversation.clone(),
        agenda.join("|"),
        team.unwrap_or_default().trim().to_string(),
        style.unwrap_or_default().trim().to_string(),
    ]
    .join("\n");
    format!("{}:{}", input.mail_id, crate::ai::fingerprint(&seed))
}

/// Agenda du cache, converti en événements du moteur : les analyses ne lisent que
/// le jour, les heures et l'intitulé. Un cache illisible est une panne serveur —
/// un agenda vide ferait proposer des créneaux déjà pris.
pub fn agenda_events(state: &ServerState) -> Result<Vec<CalendarEvent>, ApiError> {
    let rows = state.db.agenda_cache().map_err(store_error)?;
    let mut events = Vec::new();
    for row in &rows {
        events.extend(source_events(row)?);
    }
    Ok(events)
}

fn source_events(row: &AgendaCacheRow) -> Result<Vec<CalendarEvent>, ApiError> {
    let cached: Vec<ExternalEvent> = serde_json::from_str(&row.events).map_err(|error| {
        ApiError::internal(
            "store",
            format!(
                "cache d'agenda illisible pour « {} » : {error}",
                row.source_id
            ),
        )
    })?;
    Ok(cached
        .iter()
        .map(|event| CalendarEvent {
            id: match event.uid.as_deref().map(str::trim) {
                Some(uid) if !uid.is_empty() => format!("{}:{uid}", row.source_id),
                _ => format!(
                    "{}:{}:{}",
                    row.source_id,
                    event.date,
                    event.start.as_deref().unwrap_or("all-day")
                ),
            },
            date: event.date.trim().to_string(),
            start: event.start.clone().unwrap_or_default(),
            end: event.end.clone().unwrap_or_default(),
            title: event.title.clone(),
            location: event.location.clone(),
            description: event.description.clone(),
            recurring: Some(event.recurring),
            calendar: Some(row.name.clone()),
            ..CalendarEvent::default()
        })
        .collect())
}

// --- assist et description ------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AssistBody {
    account: String,
    folder: String,
    uid: u32,
    /// Ce que l'utilisateur veut dire, en une phrase.
    brief: String,
    #[serde(default)]
    team: Option<String>,
    #[serde(default)]
    style: Option<String>,
}

/// Rédaction de réponse : le mail à quitter du store, la consigne du client. Le
/// brouillon rendu n'est pas assaini, comme celui du front — il repart dans la
/// composition, qui écrit du texte.
async fn assist(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<AssistBody>,
) -> Result<Json<Value>, ApiError> {
    let brief = body.brief.trim().to_string();
    if brief.is_empty() {
        return Err(ApiError::bad_request("config", "il manque « brief »"));
    }
    let message = message_of(&state, &body.account, &body.folder, body.uid)?;
    let input = ComposeInput {
        subject: message.subject.clone(),
        to: address_label(&message.from),
        body: body_text(&message),
        conversation: String::new(),
        brief,
    };
    let text = compose_reply(
        &state.mail,
        &input,
        ComposeSections {
            team: body.team.as_deref(),
            style: body.style.as_deref(),
        },
    )
    .await?;
    Ok(Json(json!({ "text": text })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DescriptionBody {
    account: String,
    folder: String,
    uid: u32,
}

/// Description d'un mail en une phrase ; `phrase` vaut `null` quand le modèle
/// n'est pas configuré ou échoue, et c'est au client de retomber sur son extrait.
/// Le cache est lu avant tout appel : le worker de fond (Phase 4c-2) a déjà payé
/// la phrase pour ce contenu.
async fn description(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<DescriptionBody>,
) -> Result<Json<Value>, ApiError> {
    let message = message_of(&state, &body.account, &body.folder, body.uid)?;
    let input = DescriptionMailInput {
        name: sender_name(&message.from),
        subject: message.subject.clone(),
        preview: message.preview.clone(),
    };
    let mail_key = decision_mail_key(&message.account_id, &message.folder_path, message.uid);
    let content_hash = description_hash(&input);
    if let Some(phrase) = cached_description(&state, &mail_key, &content_hash) {
        return Ok(Json(json!({ "phrase": phrase })));
    }
    let phrase = llm_description(&state.mail, &input).await;
    if let Some(phrase) = phrase.as_deref() {
        state
            .db
            .put_description(&mail_key, phrase, &content_hash, now_millis())
            .map_err(store_error)?;
    }
    Ok(Json(json!({ "phrase": phrase })))
}

/// Empreinte du contenu d'une description : l'expéditeur, l'objet et l'aperçu,
/// exactement ce que le prompt envoie au modèle. Deux mails qui ne diffèrent que
/// par leur corps partagent donc leur phrase.
pub fn description_hash(input: &DescriptionMailInput) -> String {
    fingerprint(&format!(
        "{}|{}|{}",
        input.name, input.subject, input.preview
    ))
}

/// Phrase déjà calculée pour ce mail, tant que son contenu n'a pas bougé. Une
/// empreinte différente rend `None` : la phrase ne décrit plus le mail.
pub fn cached_description(
    state: &ServerState,
    mail_key: &str,
    content_hash: &str,
) -> Option<String> {
    match state.db.description(mail_key) {
        Ok(Some(row)) if row.content_hash == content_hash => Some(row.phrase),
        Ok(_) => None,
        Err(error) => {
            tracing::warn!(%error, "description en cache illisible");
            None
        }
    }
}

fn message_of(
    state: &ServerState,
    account: &str,
    folder: &str,
    uid: u32,
) -> Result<Message, ApiError> {
    state
        .mail
        .store()
        .get_message(account, folder, uid)
        .map_err(|error| ApiError::internal("store", format!("mail illisible : {error}")))?
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::NOT_FOUND,
                "config",
                format!("mail inconnu : « {account}/{folder}/{uid} »"),
            )
        })
}

/// Nom affichable de l'expéditeur : le sien s'il en a un, sinon son adresse.
fn sender_name(address: &Address) -> String {
    match address.name.as_deref().map(str::trim) {
        Some(name) if !name.is_empty() => name.to_string(),
        _ => address.email.clone(),
    }
}

/// `Nom <adresse>` quand le nom existe : la forme que le modèle reçoit du front.
fn address_label(address: &Address) -> String {
    match address.name.as_deref().map(str::trim) {
        Some(name) if !name.is_empty() => format!("{name} <{}>", address.email),
        _ => address.email.clone(),
    }
}

fn body_text(message: &Message) -> String {
    message
        .body_text
        .clone()
        .unwrap_or_else(|| message.preview.clone())
}

// --- états du front et compteurs -----------------------------------------

/// Jetons consommés par le modèle depuis le démarrage. La valeur est recopiée
/// dans `ai_stats` en passant : une panne d'écriture ne doit pas priver le client
/// de son compteur.
async fn stats(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let usage = token_usage();
    let value = json!({ "prompt": usage.prompt, "completion": usage.completion });
    if let Err(error) = state
        .db
        .set_ai_stat(USAGE_STAT_KEY, &value.to_string(), now_millis())
    {
        tracing::warn!(%error, "compteur d'usage IA non persisté");
    }
    Ok(Json(json!({
        "prompt": usage.prompt,
        "completion": usage.completion,
        "since_restart": true,
    })))
}

async fn cleanup_reviews(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let rows = state.db.cleanup_reviews().map_err(store_error)?;
    let reviews: Vec<Value> = rows
        .iter()
        .map(|row| {
            json!({
                "mailKey": row.mail_key,
                "messageId": row.message_id,
                "action": row.action,
                "reviewedAt": row.reviewed_at,
            })
        })
        .collect();
    Ok(Json(Value::Array(reviews)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CleanupReviewBody {
    #[serde(default)]
    mail_key: String,
    #[serde(default)]
    message_id: Option<String>,
    #[serde(default)]
    action: String,
}

/// Enregistre le choix d'un mail du mode Nettoyage. La date est celle du serveur :
/// deux appareils qui se contredisent laissent la dernière écriture gagner.
async fn put_cleanup_review(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<CleanupReviewBody>,
) -> Result<Json<Value>, ApiError> {
    let mail_key = body.mail_key.trim().to_string();
    if mail_key.is_empty() {
        return Err(ApiError::bad_request("config", "il manque « mailKey »"));
    }
    let action = body.action.trim().to_string();
    if !CLEANUP_ACTIONS.contains(&action.as_str()) {
        return Err(ApiError::bad_request(
            "config",
            format!("action inconnue : attendu {}", CLEANUP_ACTIONS.join(", ")),
        ));
    }
    let reviewed_at = now_millis();
    state
        .db
        .put_cleanup_review(&mail_key, body.message_id.as_deref(), &action, reviewed_at)
        .map_err(store_error)?;
    Ok(Json(json!({
        "mailKey": mail_key,
        "messageId": body.message_id,
        "action": action,
        "reviewedAt": reviewed_at,
    })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReviewKey {
    #[serde(default)]
    mail_key: Option<String>,
}

async fn delete_cleanup_review(
    State(state): State<Arc<ServerState>>,
    Query(key): Query<ReviewKey>,
) -> Result<StatusCode, ApiError> {
    let mail_key = key
        .mail_key
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ApiError::bad_request("config", "il manque « mailKey »"))?;
    match state
        .db
        .delete_cleanup_review(&mail_key)
        .map_err(store_error)?
    {
        true => Ok(StatusCode::NO_CONTENT),
        false => Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "config",
            format!("choix de nettoyage inconnu : {mail_key}"),
        )),
    }
}

async fn protected_senders(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let senders = state.db.protected_senders().map_err(store_error)?;
    Ok(Json(json!(senders)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProtectedSenderBody {
    #[serde(default)]
    sender: String,
    #[serde(default)]
    protected: bool,
}

/// Protège ou déprotège une adresse. L'adresse est normalisée comme dans le front
/// (`trim` + minuscules) : la même personne tapée autrement n'est protégée qu'une
/// fois.
async fn put_protected_sender(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<ProtectedSenderBody>,
) -> Result<Json<Value>, ApiError> {
    let sender = body.sender.trim().to_lowercase();
    if sender.is_empty() {
        return Err(ApiError::bad_request("config", "il manque « sender »"));
    }
    state
        .db
        .set_sender_protected(&sender, body.protected, now_seconds())
        .map_err(store_error)?;
    Ok(Json(
        json!({ "sender": sender, "protected": body.protected }),
    ))
}

// --- outillage ------------------------------------------------------------

/// Réserve d'extractions d'une passe de résumé : elle lit et écrit `server.db` et
/// retient si quelque chose a été écrit, pour que la route ne publie
/// `decision-updated` que sur une extraction réelle. Les workers de la Phase 4c-2
/// s'en servent de la même façon.
pub struct ExtractionCache<'a> {
    db: &'a ServerDb,
    written: AtomicBool,
}

impl<'a> ExtractionCache<'a> {
    pub fn new(db: &'a ServerDb) -> Self {
        Self {
            db,
            written: AtomicBool::new(false),
        }
    }

    pub fn written(&self) -> bool {
        self.written.load(Ordering::Relaxed)
    }
}

impl LlmExtractionStore for ExtractionCache<'_> {
    fn get(&self, mail_key: &str) -> Option<LlmExtraction> {
        self.db.get(mail_key)
    }

    fn put_all(&self, entries: &[LlmExtraction]) {
        if entries.is_empty() {
            return;
        }
        self.db.put_all(entries);
        self.written.store(true, Ordering::Relaxed);
    }
}

/// Une seule sorte d'événement par famille : le client relit la route entière, il
/// n'a pas à recomposer un état partiel.
pub fn publish(state: &ServerState, kind: &'static str) {
    state.mail.events().publish(Event {
        kind,
        account_id: String::new(),
        folder_path: String::new(),
        report: None,
        new_mails: Vec::new(),
    });
}

fn serialize_error(error: serde_json::Error) -> ApiError {
    ApiError::internal("store", format!("résultat IA non sérialisé : {error}"))
}

fn unknown_account(id: &str) -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "config",
        format!("compte inconnu : {id}"),
    )
}

#[cfg(test)]
mod tests {
    use super::{analyse_cache_key, period_key, requested_period, CLEANUP_ACTIONS};
    use crate::ai::{fingerprint, AnalyseInput, SummaryPeriodId};

    fn input() -> AnalyseInput {
        AnalyseInput {
            mail_id: "perso:INBOX:7".to_string(),
            from: "Camille <camille@example.com>".to_string(),
            subject: "Point maquettes".to_string(),
            body: "On se voit jeudi 10 h ?".to_string(),
            conversation: String::new(),
        }
    }

    /// La clé du front : `mailId:empreinte`, l'empreinte portant le corps, le fil,
    /// l'agenda et les options, séparés par des passages à la ligne.
    #[test]
    fn la_cle_d_analyse_est_celle_du_front() {
        let agenda = vec!["2026-01-05 10:00-11:00 Point équipe".to_string()];
        let seed = "On se voit jeudi 10 h ?\n\n2026-01-05 10:00-11:00 Point équipe\n\n".to_string();
        let expected = format!("perso:INBOX:7:{}", fingerprint(&seed));
        assert_eq!(analyse_cache_key(&input(), &agenda, None, None), expected);
    }

    /// Deux analyses ne partagent leur cache que si rien ne diffère : un changement
    /// de fil, d'agenda ou de style en produit une autre.
    #[test]
    fn la_cle_change_avec_le_fil_l_agenda_ou_le_style() {
        let agenda = vec!["2026-01-05 10:00-11:00 Point équipe".to_string()];
        let base = analyse_cache_key(&input(), &agenda, None, None);
        assert_ne!(analyse_cache_key(&input(), &[], None, None), base);
        assert_ne!(
            analyse_cache_key(&input(), &agenda, Some("Équipe"), None),
            base
        );
        assert_ne!(
            analyse_cache_key(&input(), &agenda, None, Some("Formel")),
            base
        );
        let with_thread = AnalyseInput {
            conversation: "--- Moi\nBien reçu.".to_string(),
            ..input()
        };
        assert_ne!(analyse_cache_key(&with_thread, &agenda, None, None), base);
        // Un style identique au caractère d'espacement près ne change rien.
        assert_eq!(
            analyse_cache_key(&input(), &agenda, Some(" Équipe "), None),
            analyse_cache_key(&input(), &agenda, Some("Équipe"), None)
        );
    }

    #[test]
    fn une_periode_inconnue_est_refusee() {
        assert_eq!(
            requested_period("morning").expect("période"),
            SummaryPeriodId::Morning
        );
        assert_eq!(
            requested_period("rolling").expect("période"),
            SummaryPeriodId::Rolling
        );
        let error = requested_period("matin").expect_err("refus");
        assert_eq!(error.status(), axum::http::StatusCode::BAD_REQUEST);
        assert_eq!(error.kind(), "config");
    }

    #[test]
    fn les_periodes_ont_la_cle_du_front() {
        assert_eq!(period_key(SummaryPeriodId::Midday), "midday");
        assert_eq!(period_key(SummaryPeriodId::Evening), "evening");
        assert_eq!(CLEANUP_ACTIONS, ["kept", "trashed", "archived"]);
    }

    /// L'empreinte d'une description couvre exactement ce que le prompt envoie au
    /// modèle : un aperçu, un objet ou un expéditeur qui change périme la phrase
    /// en cache.
    #[test]
    fn l_empreinte_de_description_suit_le_contenu_du_prompt() {
        use super::description_hash;
        use crate::ai::DescriptionMailInput;

        let input = DescriptionMailInput {
            name: "Camille".to_string(),
            subject: "Validation de la v3".to_string(),
            preview: "Bonjour, peux-tu valider la v3 ?".to_string(),
        };
        let base = description_hash(&input);
        assert_eq!(description_hash(&input.clone()), base);
        for changed in [
            DescriptionMailInput {
                name: "Marc".to_string(),
                ..input.clone()
            },
            DescriptionMailInput {
                subject: "Autre objet".to_string(),
                ..input.clone()
            },
            DescriptionMailInput {
                preview: "Autre aperçu.".to_string(),
                ..input.clone()
            },
        ] {
            assert_ne!(description_hash(&changed), base, "{changed:?}");
        }
    }

    #[test]
    fn le_contexte_equipe_serveur_reproduit_le_format_du_front() {
        let entry = serde_json::json!({
            "identity": "Roman FELDEN",
            "role": "DSI",
            "context": "Gestion infrastructure et réseau",
            "members": [
                { "name": "Alice", "scope": "Support postes" },
                { "name": "Bob", "scope": "Audiovisuel" }
            ],
            "sharedMailbox": true
        });
        let block = super::format_team_block(&entry).expect("bloc équipe");
        assert_eq!(
            block,
            "CONTEXTE UTILISATEUR (fiable, fourni par l'utilisateur)\n\
             Identité : Roman FELDEN\n\
             Rôle : DSI\n\
             Contexte : Gestion infrastructure et réseau\n\
             Équipe :\n\
             - Alice — Support postes\n\
             - Bob — Audiovisuel"
        );
    }

    #[test]
    fn le_ciblage_serveur_distingue_direct_cc_et_boite_partagee() {
        use crate::ai::summary::{mail_content_hash, mail_targeting, MailTargetingKind};
        use crate::ai::SummaryMailInput;

        let base = SummaryMailInput {
            id: "1".to_string(),
            from: "Camille".to_string(),
            email: Some("camille@test.fr".to_string()),
            subject: "Imprimante HS".to_string(),
            snippet: "L'imprimante ne répond plus".to_string(),
            timestamp: 1,
            message_id: None,
            source: None,
            has_auth_link: None,
            unread: true,
            to: Some("roman@grenoble.archi.fr".to_string()),
            cc: None,
            account_email: Some("roman@grenoble.archi.fr".to_string()),
            shared_mailbox: None,
        };
        assert_eq!(mail_targeting(&base).kind, MailTargetingKind::Direct);

        let cc = SummaryMailInput {
            to: Some("alice@grenoble.archi.fr".to_string()),
            cc: Some("roman@grenoble.archi.fr".to_string()),
            ..base.clone()
        };
        assert_eq!(mail_targeting(&cc).kind, MailTargetingKind::Cc);

        let shared = SummaryMailInput {
            to: Some("informatique@grenoble.archi.fr".to_string()),
            ..base.clone()
        };
        assert_eq!(mail_targeting(&shared).kind, MailTargetingKind::Shared);
        assert_ne!(mail_content_hash(&shared), mail_content_hash(&base));
    }

    #[tokio::test]
    async fn scoped_mails_couvre_les_dossiers_entrants_et_le_dossier_fusionne() {
        use crate::db::ServerDb;
        use crate::state::ServerState;
        use lavande_mail::model::{Folder, FolderRole, Message};
        use lavande_mail::tls::TlsOptions;
        use lavande_mail_api::discovery::DiscoveryEndpoints;
        use lavande_mail_api::secrets::SecretBackend;
        use lavande_mail_api::state::AppState;
        use std::collections::VecDeque;
        use std::sync::{Arc, Mutex};

        let dir = tempfile::tempdir().expect("tempdir");
        let mail = Arc::new(
            AppState::open_with(
                dir.path(),
                TlsOptions::default(),
                DiscoveryEndpoints::default(),
                SecretBackend::File,
            )
            .await
            .expect("mail state"),
        );
        let db = ServerDb::open(dir.path().join("server.db")).expect("db");
        db.migrate().expect("migrate");
        let db = Arc::new(db);
        let state = ServerState {
            mail,
            db,
            oidc: None,
            public_url: "http://127.0.0.1:8790".to_string(),
            webmail: false,
            ntfy: None,
            pairing_failures: Mutex::new(VecDeque::new()),
            local_login_failures: Mutex::new(VecDeque::new()),
            calendar_refresh_lock: tokio::sync::Mutex::new(()),
        };
        let store = state.mail.store();
        store
            .upsert_account("zimbra", "Travail", "roman@grenoble.archi.fr")
            .expect("compte");

        for (path, name, role) in [
            ("INBOX", "Réception", FolderRole::Inbox),
            ("Informatique", "Informatique", FolderRole::Other),
            ("Newsletters", "Newsletters", FolderRole::Other),
            ("Sent", "Envoyés", FolderRole::Sent),
            ("Trash", "Corbeille", FolderRole::Trash),
        ] {
            store
                .upsert_folder(&Folder {
                    account_id: "zimbra".to_string(),
                    path: path.to_string(),
                    name: name.to_string(),
                    role,
                    uidvalidity: 1,
                    uidnext: 10,
                    last_sync_at: None,
                    modseq: None,
                    delimiter: Some("/".to_string()),
                })
                .expect("dossier");
        }

        for (folder, uid, subject) in [
            ("INBOX", 1, "Mail principal"),
            ("Informatique", 2, "Mail informatique"),
            ("Newsletters", 3, "Mail newsletter"),
            ("Sent", 4, "Mail envoyé"),
            ("Trash", 5, "Mail supprimé"),
        ] {
            let msg = Message {
                account_id: "zimbra".to_string(),
                folder_path: folder.to_string(),
                uid,
                uidvalidity: 1,
                thread_id: format!("t{uid}"),
                message_id: Some(format!("<m{uid}@test>")),
                in_reply_to: None,
                references: Vec::new(),
                from: lavande_mail::model::Address {
                    name: Some("Alice".to_string()),
                    email: "alice@grenoble.archi.fr".to_string(),
                },
                to: Vec::new(),
                cc: Vec::new(),
                subject: subject.to_string(),
                date: Some(chrono::Utc::now()),
                flags: lavande_mail::model::Flags {
                    unread: true,
                    starred: false,
                    answered: false,
                },
                size: 100,
                pgp: lavande_mail::model::PgpState::None,
                pgp_detail: None,
                preview: "Aperçu".to_string(),
                body_text: None,
                body_html: None,
                spam_score: None,
                spam_action: None,
                spam_symbols: Vec::new(),
                attachments: Vec::new(),
            };
            store.upsert_message(&msg).expect("message");
        }

        // Par défaut (aucun ai_folders ni dossier fusionné) : INBOX + Other, hors Sent/Trash.
        let (default_mails, _) = super::scoped_mails(&state, Some("zimbra")).expect("scoped");
        let default_subjects: Vec<&str> =
            default_mails.iter().map(|m| m.subject.as_str()).collect();
        assert!(default_subjects.contains(&"Mail principal"));
        assert!(default_subjects.contains(&"Mail informatique"));
        assert!(default_subjects.contains(&"Mail newsletter"));
        assert!(!default_subjects.contains(&"Mail envoyé"));
        assert!(!default_subjects.contains(&"Mail supprimé"));

        // Avec un dossier fusionné activé (INBOX + Informatique) : le résumé suit ce périmètre.
        state
            .db
            .set_prefs(
                &serde_json::json!({
                    "mergedFolders": {
                        "zimbra": {
                            "enabled": true,
                            "label": "Tous",
                            "folders": ["INBOX", "Informatique"]
                        }
                    }
                })
                .to_string(),
                1_000,
            )
            .expect("prefs");

        let (merged_mails, _) = super::scoped_mails(&state, Some("zimbra")).expect("scoped merged");
        let merged_subjects: Vec<&str> = merged_mails.iter().map(|m| m.subject.as_str()).collect();
        assert_eq!(merged_subjects.len(), 2);
        assert!(merged_subjects.contains(&"Mail principal"));
        assert!(merged_subjects.contains(&"Mail informatique"));
    }
}
