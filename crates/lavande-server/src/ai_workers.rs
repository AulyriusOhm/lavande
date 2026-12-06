//! Workers IA de fond (Phase 4c-2) : ce que le serveur fait de lui-même, sans
//! requête à l'origine.
//!
//! Trois workers, quatre travaux, tous lancés après la veille IDLE :
//!
//! - l'**extraction** des tâches et rendez-vous des mails récents, sur arrivée de
//!   courrier (rafale regroupée), avec les moteurs de la Phase 4b et le cache
//!   d'extractions de la Phase 4c-1 — les suggestions produites passent par la
//!   déduplication `sg:` de `planning`, donc un même mail relu dix fois n'en
//!   produit qu'une ;
//! - la **description** d'un mail en une phrase, sur les mails que le client
//!   afficherait en mode « Description IA · phrase », mise en cache pour que
//!   `/api/ai/description` n'appelle pas le modèle deux fois sur le même contenu ;
//! - le **résumé** de la plage courante, régénéré au changement de plage et après
//!   une rafale de nouveaux mails — la route de la Phase 4c-1 s'occupant du cache
//!   par signature, un passage inutile ne coûte rien ;
//! - la **purge** des caches IA qui vieillissent (30 jours), pour que `server.db`
//!   ne grossisse pas indéfiniment.
//!
//! Rien ici n'écrit de prompt : les moteurs restent `crate::ai`, les entrées
//! s'assemblent comme dans `ai_api` (`scoped_mails`, `decision_config`,
//! `ExtractionCache`). Un modèle en échec ou muet est journalisé et la passe
//! s'arrête là : pas de rejeu, c'est l'événement suivant qui relancera.

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use chrono::{DateTime, Datelike, Local, NaiveDate, Weekday};
use serde_json::{json, Value};
use tokio::sync::broadcast;
use tokio::task::JoinHandle;
use tokio::time::timeout;

use lavande_mail::MailDecision;
use lavande_mail_api::events::Event;

use crate::ai::{
    current_period, decision_mail_key, is_iso_day, llm_description, llm_ready, suggest_events,
    suggest_tasks, AiTasksConfig, DescriptionMailInput, SummaryEvent, SummaryHybridOptions,
    SummaryMailInput, SummaryPeriodId, SummaryTask, DEFAULT_AI_TASKS,
};
use crate::ai_api::{self, ExtractionCache};
use crate::db::now_millis;
use crate::planning;
use crate::state::ServerState;

/// Regroupement d'une rafale d'arrivées : dix mails qui tombent ensemble ne
/// valent qu'une passe, et le modèle ne voit pas dix fois la même boîte.
const ARRIVAL_DEBOUNCE: Duration = Duration::from_secs(2);

/// Borne d'un appel au modèle, celle du dialogue du démon (`llm::CHAT_TIMEOUT`) :
/// un endpoint muet ne retient pas le worker au-delà.
const LLM_TIMEOUT: Duration = Duration::from_secs(120);

/// Vérification de la plage du résumé : la granularité d'une journée tient
/// largement dans une minute, et un `server.db` relu toutes les minutes ne coûte
/// rien.
const PERIOD_CHECK_INTERVAL: Duration = Duration::from_secs(60);

/// Attente avant de résumer une arrivée : le courrier arrive par paquets, et un
/// résumé par mail serait un résumé par minute.
const SUMMARY_DEBOUNCE: Duration = Duration::from_secs(2 * 60);

/// Fréquence de la purge : les caches ne vieillissent pas vite, quatre passages
/// par jour suffisent à les tenir.
const PURGE_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

/// Durée de vie d'une entrée de cache IA, en millisecondes : les extractions, les
/// analyses et les descriptions ne concernent que la fenêtre des mails récents,
/// dont la plus large est d'une semaine.
pub const AI_CACHE_TTL_MS: i64 = 30 * 24 * 60 * 60 * 1_000;

/// Nombre de descriptions produites par passe, celui du front
/// (`LLM_DESCRIPTION_BATCH`) : une boîte pleine au premier passage ne déclenche
/// pas quarante appels d'affilée.
const DESCRIPTION_BATCH: usize = 6;

/// Étiquette des suggestions de fond, celle que le front écrit dans sa
/// description (`proposeTasks(…, "Suggestion IA")`).
const TASK_LABEL: &str = "Suggestion IA";
const EVENT_LABEL: &str = "Rendez-vous IA";

/// Lance les workers IA de fond. Les tâches vivent aussi longtemps que le
/// serveur : leurs `JoinHandle` sont abandonnés comme ceux du cache d'agenda.
pub fn spawn(state: Arc<ServerState>) {
    spawn_ai_pipeline(Arc::clone(&state));
    spawn_summary_scheduler(Arc::clone(&state));
    spawn_cache_purge(state);
}

// --- extraction et descriptions -------------------------------------------

/// Worker d'extraction : suit le flux interne des événements, regroupe une
/// rafale d'arrivées puis fait une passe. Un premier passage au démarrage
/// rattrape ce qui est arrivé pendant l'arrêt du serveur — le cache fait qu'il ne
/// repayerait presque rien.
pub fn spawn_ai_pipeline(state: Arc<ServerState>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut receiver = state.mail.events().subscribe();
        pipeline_pass(&state).await;
        loop {
            let event = loop {
                match receiver.recv().await {
                    Ok((_, event)) => break event,
                    // Un worker plus lent que la file perd des événements : la
                    // passe suivante verra les mêmes mails.
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => return,
                }
            };
            if !arrival(&event) {
                continue;
            }
            if !settle(&mut receiver).await {
                return;
            }
            pipeline_pass(&state).await;
        }
    })
}

/// Attend la fin d'une rafale : rend la main quand plus aucune arrivée de
/// courrier n'a eu lieu pendant [`ARRIVAL_DEBOUNCE`], `false` quand le flux se
/// ferme (le serveur s'arrête). Les autres événements (préfs, planif…) ne
/// repoussent pas l'échéance.
async fn settle(receiver: &mut broadcast::Receiver<(u64, Event)>) -> bool {
    let mut deadline = tokio::time::Instant::now() + ARRIVAL_DEBOUNCE;
    loop {
        match tokio::time::timeout_at(deadline, receiver.recv()).await {
            Err(_) => return true,
            Ok(Ok((_, event))) if arrival(&event) => {
                deadline = tokio::time::Instant::now() + ARRIVAL_DEBOUNCE;
            }
            Ok(Ok(_)) => continue,
            Ok(Err(broadcast::error::RecvError::Lagged(_))) => {
                deadline = tokio::time::Instant::now() + ARRIVAL_DEBOUNCE;
            }
            Ok(Err(broadcast::error::RecvError::Closed)) => return false,
        }
    }
}

/// Une passe complète : les mails du périmètre, leurs décisions Système 1, puis
/// l'extraction et les descriptions. Rien n'est tenté sans consentement explicite
/// au modèle ni sans modèle configuré.
pub async fn pipeline_pass(state: &ServerState) {
    let config = ai_tasks_config(state);
    let descriptions = descriptions_enabled(state);
    if !config.enabled && !descriptions {
        return;
    }
    if !ai_api::summary_config(state).llm_consent {
        tracing::debug!("workers IA : pas de consentement au modèle, passe sautée");
        return;
    }
    if !llm_ready(&state.mail).await {
        tracing::debug!("workers IA : aucun modèle configuré, passe sautée");
        return;
    }
    let (mails, decisions) = match ai_api::scoped_mails(state, None) {
        Ok(scoped) => scoped,
        Err(error) => {
            tracing::warn!(error = error.message(), "mails du périmètre illisibles");
            return;
        }
    };
    let mails = shared_mails(&mails, &config);
    if mails.is_empty() {
        return;
    }
    let now = Local::now();
    if config.enabled {
        extract(state, &config, &mails, &decisions, now).await;
    }
    if descriptions {
        describe(state, &mails, &decisions).await;
    }
}

/// Extrait tâches et rendez-vous et les enregistre en suggestions en attente.
async fn extract(
    state: &ServerState,
    config: &AiTasksConfig,
    mails: &[SummaryMailInput],
    decisions: &[MailDecision],
    now: DateTime<Local>,
) {
    let decision_config = ai_api::decision_config(state);
    let decision_ready =
        ai_api::decision_ready(state, &decision_config).await || !decisions.is_empty();
    let cache = ExtractionCache::new(&state.db);
    let options = SummaryHybridOptions {
        hybrid: true,
        decision_ready,
        decisions,
        thresholds: decision_config.thresholds.clone(),
        custom_categories: &decision_config.custom_categories,
        trusted_senders: &decision_config.trusted_senders,
        trusted_domains: &decision_config.trusted_domains,
        llm_cache: Some(&cache),
        force: false,
        on_partial: None,
    };
    let today = now.date_naive();
    let context = ai_api::team_context_from_prefs(state, None);
    let mut inserted = 0;
    let tasks = suggest_tasks(&state.mail, config, mails, now, &context, Some(&options));
    if let Some(tasks) = bounded("tâches", tasks).await {
        for task in &tasks {
            inserted += store_task(state, task, mails, today);
        }
    }
    if config.events {
        let events = suggest_events(&state.mail, config, mails, now, &context, Some(&options));
        if let Some(events) = bounded("rendez-vous", events).await {
            for event in &events {
                inserted += store_event(state, event, mails, today);
            }
        }
    }
    // Les extractions écrites changent le résumé des mails concernés : c'est le
    // même signal que la route, pour que les autres clients relisent.
    if cache.written() {
        ai_api::publish(state, "decision-updated");
    }
    if inserted > 0 {
        tracing::info!(suggestions = inserted, "suggestions IA enregistrées");
        ai_api::publish(state, "planning-updated");
    }
}

/// Décrit les mails que le client afficherait en phrase, au plus
/// [`DESCRIPTION_BATCH`] par passe. Une phrase déjà en cache pour le même contenu
/// n'est pas redemandée, et une description déjà portée par la décision du mail
/// non plus.
async fn describe(state: &ServerState, mails: &[SummaryMailInput], decisions: &[MailDecision]) {
    let mut described = 0;
    for mail in newest_first(mails) {
        if described >= DESCRIPTION_BATCH {
            break;
        }
        let Some(source) = &mail.source else {
            continue;
        };
        if decision_of(decisions, mail)
            .and_then(|decision| decision.description.as_deref())
            .is_some_and(|phrase| !phrase.trim().is_empty())
        {
            continue;
        }
        let input = DescriptionMailInput {
            name: mail.from.clone(),
            subject: mail.subject.clone(),
            preview: mail.snippet.clone(),
        };
        let mail_key = decision_mail_key(&source.account_id, &source.folder_path, source.uid);
        let content_hash = ai_api::description_hash(&input);
        if ai_api::cached_description(state, &mail_key, &content_hash).is_some() {
            continue;
        }
        let phrase = bounded("description", llm_description(&state.mail, &input)).await;
        let Some(phrase) = phrase else {
            continue;
        };
        match state
            .db
            .put_description(&mail_key, &phrase, &content_hash, now_millis())
        {
            Ok(()) => described += 1,
            Err(error) => tracing::warn!(%error, "description non enregistrée"),
        }
    }
    if described > 0 {
        tracing::debug!(descriptions = described, "descriptions IA en cache");
    }
}

/// Borne un appel au modèle. `None` couvre les deux issues d'un échec : le moteur
/// a renoncé, ou il n'a pas répondu dans le délai.
async fn bounded<T>(label: &str, call: impl Future<Output = Option<T>>) -> Option<T> {
    match timeout(LLM_TIMEOUT, call).await {
        Ok(result) => result,
        Err(_) => {
            tracing::warn!(
                appel = label,
                "appel au modèle abandonné après {} s",
                LLM_TIMEOUT.as_secs()
            );
            None
        }
    }
}

// --- résumé de fond -------------------------------------------------------

/// Worker du résumé : vérifie la plage courante toutes les minutes et résume
/// après une rafale d'arrivées. Le premier tour résume tout de suite, pour que le
/// premier client trouve un résumé à jour.
pub fn spawn_summary_scheduler(state: Arc<ServerState>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut receiver = state.mail.events().subscribe();
        let mut ticker = tokio::time::interval(PERIOD_CHECK_INTERVAL);
        // Un serveur arrêté un moment ne rattrape pas les minutes manquées : un
        // seul passage suffit à remettre le résumé à jour.
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut last_period: Option<SummaryPeriodId> = None;
        let mut arrivals: Option<Instant> = None;
        loop {
            match next_wake(&mut ticker, &mut receiver).await {
                Wake::Closed => break,
                Wake::Arrival => {
                    arrivals.get_or_insert_with(Instant::now);
                }
                Wake::Tick => {}
            }
            let period = current_period(&ai_api::summary_config(&state), Local::now()).id;
            let rolled = last_period != Some(period);
            last_period = Some(period);
            if !summary_due(rolled, arrivals.map(|at| at.elapsed())) {
                continue;
            }
            arrivals = None;
            summary_pass(&state).await;
        }
    })
}

/// Ce qui réveille la boucle du résumé : son horloge, une arrivée de courrier, ou
/// la fermeture du flux.
enum Wake {
    Tick,
    Arrival,
    Closed,
}

async fn next_wake(
    ticker: &mut tokio::time::Interval,
    receiver: &mut broadcast::Receiver<(u64, Event)>,
) -> Wake {
    tokio::select! {
        _ = ticker.tick() => Wake::Tick,
        received = receiver.recv() => match received {
            Ok((_, event)) if arrival(&event) => Wake::Arrival,
            Ok(_) => Wake::Tick,
            Err(broadcast::error::RecvError::Lagged(_)) => Wake::Arrival,
            Err(broadcast::error::RecvError::Closed) => Wake::Closed,
        },
    }
}

/// Faut-il résumer ? Un changement de plage (matin, midi, soir) ou une arrivée
/// qui a dépassé son attente. La signature des mails, elle, est l'affaire de
/// `summarize` : un jeu inchangé rend le cache sans appeler le modèle.
fn summary_due(rolled: bool, since: Option<Duration>) -> bool {
    rolled || since.is_some_and(|elapsed| elapsed >= SUMMARY_DEBOUNCE)
}

/// Un passage de résumé, borné comme un appel de route. Rien n'est journalisé
/// quand la signature n'a pas changé : `summarize` rend le cache en silence.
pub async fn summary_pass(state: &ServerState) {
    let call = ai_api::summarize(state, None, None, false, "");
    match timeout(LLM_TIMEOUT, call).await {
        Ok(Ok(result)) => tracing::debug!(
            source = ?result.source,
            mails = result.mail_count,
            "résumé de fond régénéré"
        ),
        Ok(Err(error)) => {
            tracing::warn!(error = error.message(), "résumé de fond impossible");
        }
        Err(_) => tracing::warn!("résumé de fond abandonné après {} s", LLM_TIMEOUT.as_secs()),
    }
}

// --- purge des caches -----------------------------------------------------

/// Worker de purge : efface les entrées de cache IA plus vieilles que
/// [`AI_CACHE_TTL_MS`], toutes les six heures.
pub fn spawn_cache_purge(state: Arc<ServerState>) -> JoinHandle<()> {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(PURGE_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            purge_pass(&state);
        }
    })
}

/// Purge les caches IA périmés. Un échec reste un avertissement : les caches sont
/// un coût, pas une dépendance de l'API.
pub fn purge_pass(state: &ServerState) {
    match state.db.purge_ai_caches(now_millis(), AI_CACHE_TTL_MS) {
        Ok(0) => {}
        Ok(purged) => tracing::debug!(purged, "caches IA purgés"),
        Err(error) => tracing::warn!(%error, "purge des caches IA impossible"),
    }
}

// --- réglages et conversions ----------------------------------------------

/// Une arrivée de courrier, comme le répartiteur push l'entend.
fn arrival(event: &Event) -> bool {
    crate::push::mail_arrival(event) && !event.new_mails.is_empty()
}

/// Document de préférences du serveur ; `None` quand le client n'a rien écrit ou
/// qu'il est illisible — les défauts du front s'appliquent alors.
fn prefs_document(state: &ServerState) -> Option<Value> {
    let stored = match state.db.prefs() {
        Ok(stored) => stored?,
        Err(error) => {
            tracing::warn!(%error, "préférences illisibles");
            return None;
        }
    };
    match serde_json::from_str(&stored) {
        Ok(document) => Some(document),
        Err(error) => {
            tracing::warn!(%error, "préférences illisibles");
            None
        }
    }
}

/// Réglages des suggestions, `aiTasks` du document de préférences. Les défauts
/// sont ceux du front : suggestions actives, fenêtre de 48 h, aucun compte exclu.
fn ai_tasks_config(state: &ServerState) -> AiTasksConfig {
    let Some(section) = prefs_document(state).and_then(|document| document.get("aiTasks").cloned())
    else {
        return DEFAULT_AI_TASKS;
    };
    serde_json::from_value(section).unwrap_or_else(|error| {
        tracing::warn!(%error, "réglages de suggestions illisibles, défauts appliqués");
        DEFAULT_AI_TASKS
    })
}

/// La phrase de description n'est affichée qu'en mode « Description IA » avec le
/// style « phrase » : sans les deux, le worker ne paierait que pour personne.
fn descriptions_enabled(state: &ServerState) -> bool {
    let Some(document) = prefs_document(state) else {
        return false;
    };
    document.get("mailPreview").and_then(Value::as_str) == Some("ai")
        && document.get("mailPreviewStyle").and_then(Value::as_str) == Some("phrase")
}

/// Mails dont les suggestions sont permises : ceux des boîtes que l'utilisateur
/// n'a pas exclues. La fenêtre, elle, est appliquée par les moteurs.
fn shared_mails(mails: &[SummaryMailInput], config: &AiTasksConfig) -> Vec<SummaryMailInput> {
    mails
        .iter()
        .filter(|mail| match &mail.source {
            Some(source) => !config.excluded_accounts.contains(&source.account_id),
            None => true,
        })
        .cloned()
        .collect()
}

/// Mails du plus récent au plus ancien, comme `recent_mails` les ordonne.
fn newest_first(mails: &[SummaryMailInput]) -> Vec<&SummaryMailInput> {
    let mut sorted: Vec<&SummaryMailInput> = mails.iter().collect();
    sorted.sort_by_key(|mail| std::cmp::Reverse(mail.timestamp));
    sorted
}

fn decision_of<'a>(
    decisions: &'a [MailDecision],
    mail: &SummaryMailInput,
) -> Option<&'a MailDecision> {
    let source = mail.source.as_ref()?;
    decisions.iter().find(|decision| {
        decision.account_id == source.account_id
            && decision.folder_path == source.folder_path
            && decision.uid == source.uid
    })
}

fn mail_by_id<'a>(mails: &'a [SummaryMailInput], id: &str) -> Option<&'a SummaryMailInput> {
    mails.iter().find(|mail| mail.id == id)
}

/// Enregistre une tâche extraite en suggestion en attente. Rend `true` quand la
/// suggestion est nouvelle : la déduplication `sg:` de `planning` fait le reste.
fn store_task(
    state: &ServerState,
    task: &SummaryTask,
    mails: &[SummaryMailInput],
    today: NaiveDate,
) -> usize {
    let mail = task.mail_id.as_deref().and_then(|id| mail_by_id(mails, id));
    let mut suggestion = task_suggestion(task, mail, today);
    match planning::insert_suggestion(&state.db, &mut suggestion) {
        Ok(true) => 1,
        Ok(false) => 0,
        Err(error) => {
            tracing::warn!(
                error = error.message(),
                "suggestion de tâche non enregistrée"
            );
            0
        }
    }
}

/// Même chose pour un rendez-vous : une suggestion d'agenda, jamais un événement.
fn store_event(
    state: &ServerState,
    event: &SummaryEvent,
    mails: &[SummaryMailInput],
    today: NaiveDate,
) -> usize {
    let mail = event
        .mail_id
        .as_deref()
        .and_then(|id| mail_by_id(mails, id));
    let mut suggestion = event_suggestion(event, mail, today);
    match planning::insert_suggestion(&state.db, &mut suggestion) {
        Ok(true) => 1,
        Ok(false) => 0,
        Err(error) => {
            tracing::warn!(
                error = error.message(),
                "suggestion de rendez-vous non enregistrée"
            );
            0
        }
    }
}

/// Suggestion d'une tâche extraite, champ pour champ celle de `summarySuggestion`
/// du front. L'identifiant de déduplication n'est pas posé ici : `planning` le
/// calcule à partir du compte, du mail et de la proposition, comme la route.
fn task_suggestion(task: &SummaryTask, mail: Option<&SummaryMailInput>, today: NaiveDate) -> Value {
    let day = if is_iso_day(&task.due) {
        task.due.as_str()
    } else {
        ""
    };
    let when = format_due(day, today);
    let description = if when.is_empty() {
        TASK_LABEL.to_string()
    } else {
        format!("{TASK_LABEL} · échéance {when}")
    };
    let mut suggestion = json!({
        "mailId": task.mail_id.clone().unwrap_or_default(),
        "account": account_of(mail),
        "ai": true,
        "from": sender_of(&task.from, mail),
        "subject": mail.map(|mail| mail.subject.clone()).unwrap_or_default(),
        "proposal": task.title,
        "due": when,
        "dueTone": due_tone(day, today),
        "tone": 0,
        "description": description,
        "timestamp": timestamp_of(mail),
    });
    if let Some(assignee) = task.assignee.clone().filter(|name| !name.trim().is_empty()) {
        suggestion["assignee"] = Value::String(assignee);
    }
    suggestion
}

/// Suggestion d'un rendez-vous extrait : la même forme que `eventSuggestion` du
/// front, créneau compris — deux réunions du même mail le même jour restent deux
/// suggestions.
fn event_suggestion(
    event: &SummaryEvent,
    mail: Option<&SummaryMailInput>,
    today: NaiveDate,
) -> Value {
    let day = if is_iso_day(&event.date) {
        event.date.as_str()
    } else {
        ""
    };
    let hours = match (event.start.as_str(), event.end.as_str()) {
        ("", _) => String::new(),
        (start, "") => start.to_string(),
        (start, end) => format!("{start}–{end}"),
    };
    let when = [format_due(day, today), hours]
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let description = [
        EVENT_LABEL.to_string(),
        when,
        event.location.clone().unwrap_or_default(),
    ]
    .into_iter()
    .filter(|part| !part.is_empty())
    .collect::<Vec<_>>()
    .join(" · ");
    let mut suggestion = json!({
        "kind": "event",
        "mailId": event.mail_id.clone().unwrap_or_default(),
        "account": account_of(mail),
        "ai": true,
        "from": sender_of(&event.from, mail),
        "subject": mail.map(|mail| mail.subject.clone()).unwrap_or_default(),
        "proposal": event.title,
        "due": format_due(day, today),
        "dueTone": due_tone(day, today),
        "tone": 0,
        "description": description,
        "date": event.date,
        "start": event.start,
        "end": event.end,
        "timestamp": timestamp_of(mail),
    });
    if let Some(location) = event
        .location
        .clone()
        .filter(|place| !place.trim().is_empty())
    {
        suggestion["location"] = Value::String(location);
    }
    suggestion
}

fn account_of(mail: Option<&SummaryMailInput>) -> String {
    mail.and_then(|mail| mail.source.as_ref())
        .map(|source| source.account_id.clone())
        .unwrap_or_default()
}

/// Expéditeur affiché : celui que le modèle a retenu, sinon celui du mail.
fn sender_of(from: &str, mail: Option<&SummaryMailInput>) -> String {
    let from = from.trim();
    if !from.is_empty() {
        return from.to_string();
    }
    match mail.map(|mail| mail.from.trim()) {
        Some(name) if !name.is_empty() => name.to_string(),
        _ => "Résumé".to_string(),
    }
}

/// Horodatage qui ordonne les suggestions : celui du mail, pour que la fenêtre
/// d'affichage du front (48 h) écarte les mêmes suggestions que côté client.
fn timestamp_of(mail: Option<&SummaryMailInput>) -> i64 {
    match mail.map(|mail| mail.timestamp) {
        Some(timestamp) if timestamp > 0 => timestamp,
        _ => now_millis(),
    }
}

/// `formatDueDate` du front : « aujourd'hui », « demain », puis le jour abrégé.
/// Un jour qui n'existe pas au calendrier ne s'affiche pas.
fn format_due(day: &str, today: NaiveDate) -> String {
    if day.is_empty() {
        return String::new();
    }
    let Ok(date) = day.parse::<NaiveDate>() else {
        return String::new();
    };
    match (date - today).num_days() {
        0 => "aujourd'hui".to_string(),
        1 => "demain".to_string(),
        _ => format!(
            "{} {} {}",
            weekday_abbr(date.weekday()),
            date.day(),
            month_abbr(date.month())
        ),
    }
}

/// `dueToneFor` du front : en retard, imminent (demain inclus), puis souple.
fn due_tone(day: &str, today: NaiveDate) -> &'static str {
    if day.is_empty() {
        return "none";
    }
    let Ok(date) = day.parse::<NaiveDate>() else {
        return "none";
    };
    if date < today {
        "late"
    } else if date <= today.succ_opt().unwrap_or(today) {
        "soon"
    } else {
        "soft"
    }
}

fn weekday_abbr(day: Weekday) -> &'static str {
    match day {
        Weekday::Mon => "lun",
        Weekday::Tue => "mar",
        Weekday::Wed => "mer",
        Weekday::Thu => "jeu",
        Weekday::Fri => "ven",
        Weekday::Sat => "sam",
        Weekday::Sun => "dim",
    }
}

fn month_abbr(month: u32) -> &'static str {
    [
        "janv", "févr", "mars", "avr", "mai", "juin", "juil", "août", "sept", "oct", "nov", "déc",
    ][month.saturating_sub(1).min(11) as usize]
}

#[cfg(test)]
mod tests {
    use super::{
        due_tone, format_due, shared_mails, summary_due, task_suggestion, DESCRIPTION_BATCH,
        SUMMARY_DEBOUNCE,
    };
    use crate::ai::{
        recent_mails, AiTasksConfig, MailSource, SummaryMailInput, SummaryTask, DEFAULT_AI_TASKS,
    };
    use crate::db::{now_millis, ServerDb};
    use crate::planning;
    use chrono::NaiveDate;
    use std::time::Duration;

    fn today() -> NaiveDate {
        NaiveDate::from_ymd_opt(2026, 1, 5).expect("jour de référence")
    }

    fn mail(id: &str, account: &str, timestamp: i64) -> SummaryMailInput {
        SummaryMailInput {
            id: id.to_string(),
            from: "Camille".to_string(),
            email: Some("camille@example.com".to_string()),
            subject: "Validation de la v3".to_string(),
            snippet: "Bonjour, peux-tu valider la v3 avant vendredi ?".to_string(),
            timestamp,
            message_id: Some("<1@example.com>".to_string()),
            source: Some(MailSource {
                account_id: account.to_string(),
                folder_path: "INBOX".to_string(),
                uid: 1,
            }),
            has_auth_link: None,
            unread: true,
            to: None,
            cc: None,
            account_email: None,
            shared_mailbox: None,
        }
    }

    /// Le libellé et le ton d'échéance du front, à la date de référence.
    #[test]
    fn l_echeance_s_affiche_comme_cote_client() {
        assert_eq!(format_due("", today()), "");
        assert_eq!(format_due("2026-01-05", today()), "aujourd'hui");
        assert_eq!(format_due("2026-01-06", today()), "demain");
        assert_eq!(format_due("2026-01-07", today()), "mer 7 janv");
        assert_eq!(format_due("2026-03-02", today()), "lun 2 mars");
        // Un jour hors calendrier n'est pas un jour : rien plutôt qu'une date fausse.
        assert_eq!(format_due("2026-02-31", today()), "");

        assert_eq!(due_tone("", today()), "none");
        assert_eq!(due_tone("2026-01-04", today()), "late");
        assert_eq!(due_tone("2026-01-05", today()), "soon");
        assert_eq!(due_tone("2026-01-06", today()), "soon");
        assert_eq!(due_tone("2026-01-07", today()), "soft");
    }

    /// Une tâche extraite devient la suggestion du client : mêmes champs, même
    /// compte, même horodatage de mail.
    #[test]
    fn une_tache_extruite_devient_la_suggestion_du_client() {
        let mail = mail("perso:INBOX:1", "perso", 1_700_000_000_000);
        let task = SummaryTask {
            title: "Valider la v3".to_string(),
            due: "2026-01-07".to_string(),
            from: "Camille".to_string(),
            mail_id: Some("perso:INBOX:1".to_string()),
            assignee: Some("Marc".to_string()),
        };
        let suggestion = task_suggestion(&task, Some(&mail), today());
        assert_eq!(suggestion["proposal"], "Valider la v3");
        assert_eq!(suggestion["mailId"], "perso:INBOX:1");
        assert_eq!(suggestion["account"], "perso");
        assert_eq!(suggestion["ai"], true);
        assert_eq!(suggestion["from"], "Camille");
        assert_eq!(suggestion["subject"], "Validation de la v3");
        assert_eq!(suggestion["due"], "mer 7 janv");
        assert_eq!(suggestion["dueTone"], "soft");
        assert_eq!(
            suggestion["description"],
            "Suggestion IA · échéance mer 7 janv"
        );
        assert_eq!(suggestion["assignee"], "Marc");
        assert_eq!(suggestion["timestamp"], 1_700_000_000_000_i64);
        assert!(
            suggestion.get("kind").is_none(),
            "une tâche n'est pas un rendez-vous"
        );

        // Sans mail retrouvé et sans échéance : la suggestion reste proposable.
        let orphan = task_suggestion(
            &SummaryTask {
                title: "Relancer le client".to_string(),
                due: "aucune".to_string(),
                from: String::new(),
                mail_id: None,
                assignee: None,
            },
            None,
            today(),
        );
        assert_eq!(orphan["account"], "");
        assert_eq!(orphan["from"], "Résumé");
        assert_eq!(orphan["due"], "");
        assert_eq!(orphan["dueTone"], "none");
        assert_eq!(orphan["description"], "Suggestion IA");
        assert!(orphan.get("assignee").is_none());
    }

    /// Deux passes sur la même extraction ne produisent qu'une suggestion : la
    /// déduplication `sg:` de `planning` est bien celle des routes.
    #[test]
    fn deux_passes_identiques_ne_font_qu_une_suggestion() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        let mail = mail("perso:INBOX:1", "perso", 1_700_000_000_000);
        let task = SummaryTask {
            title: "Valider la v3".to_string(),
            due: "2026-01-07".to_string(),
            from: "Camille".to_string(),
            mail_id: Some("perso:INBOX:1".to_string()),
            assignee: None,
        };
        let mut first = task_suggestion(&task, Some(&mail), today());
        assert!(planning::insert_suggestion(&db, &mut first).expect("insertion"));
        let id = first["id"].as_str().expect("identifiant").to_string();
        assert!(id.starts_with("sg:"), "{id}");

        // Même proposition écrite autrement : même identifiant, donc pas de doublon.
        let mut again = task_suggestion(
            &SummaryTask {
                title: "  valider la v3 !!  ".to_string(),
                ..task
            },
            Some(&mail),
            today(),
        );
        assert!(!planning::insert_suggestion(&db, &mut again).expect("insertion"));
        assert_eq!(again["id"], id);
        assert_eq!(db.planning_suggestions().expect("liste").len(), 1);
    }

    /// Les mails d'un compte exclu ne produisent ni suggestion ni description ; la
    /// fenêtre reste celle du front (48 h par défaut).
    #[test]
    fn les_mails_exclus_et_hors_fenetre_ne_produisent_rien() {
        let now = 1_700_000_000_000;
        let mails = vec![
            mail("perso:INBOX:1", "perso", now - 60 * 60_000),
            mail("pro:INBOX:1", "pro", now - 60 * 60_000),
            mail("perso:INBOX:2", "perso", now - 49 * 3_600_000),
        ];
        let config = AiTasksConfig {
            excluded_accounts: vec!["pro".to_string()],
            ..DEFAULT_AI_TASKS
        };
        let shared = shared_mails(&mails, &config);
        assert_eq!(
            shared
                .iter()
                .map(|mail| mail.id.as_str())
                .collect::<Vec<_>>(),
            ["perso:INBOX:1", "perso:INBOX:2"]
        );
        let window = recent_mails(&shared, config.window_hours, now);
        assert_eq!(
            window
                .iter()
                .map(|mail| mail.id.as_str())
                .collect::<Vec<_>>(),
            ["perso:INBOX:1"],
            "le mail de 49 h sort de la fenêtre de 48 h du front"
        );
        assert_eq!(DESCRIPTION_BATCH, 6, "la borne de description du front");
    }

    /// Le résumé attend la fin d'une rafale, sauf si la plage a changé.
    #[test]
    fn le_resume_attend_la_fin_d_une_rafale() {
        assert!(summary_due(true, None), "changement de plage");
        assert!(!summary_due(false, None));
        assert_eq!(SUMMARY_DEBOUNCE, Duration::from_secs(120));
        assert!(
            summary_due(false, Some(SUMMARY_DEBOUNCE)),
            "rafale assez ancienne"
        );
        assert!(!summary_due(false, Some(Duration::from_secs(30))));
    }

    /// Une suggestion de tâche porte le JSON que la route stocke : les colonnes de
    /// `planning` (`id`, `status`) sont posées à l'insertion, pas avant.
    #[test]
    fn la_suggestion_stockee_garde_ses_champs() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        let mail = mail("perso:INBOX:1", "perso", now_millis());
        let mut suggestion = task_suggestion(
            &SummaryTask {
                title: "Envoyer le devis".to_string(),
                due: "2026-01-06".to_string(),
                from: String::new(),
                mail_id: Some("perso:INBOX:1".to_string()),
                assignee: None,
            },
            Some(&mail),
            today(),
        );
        assert!(planning::insert_suggestion(&db, &mut suggestion).expect("insertion"));
        let id = suggestion["id"].as_str().expect("identifiant");
        let row = db.planning_suggestion(id).expect("lecture");
        let row = row.expect("suggestion");
        assert_eq!(row.status, "pending");
        let stored: serde_json::Value = serde_json::from_str(&row.payload).expect("JSON");
        assert_eq!(stored["proposal"], "Envoyer le devis");
        assert_eq!(stored["due"], "demain");
    }
}
