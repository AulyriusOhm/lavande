//! `/api/calendar` : cache serveur des agendas externes (CalDAV / Google Calendar),
//! rafraîchi toutes les 15 min dans `server.db`. Une source en échec conserve sa
//! dernière version en cache.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Local, NaiveDate, NaiveTime, TimeZone, Utc};
use serde::Deserialize;
use serde_json::{json, Value};

use lavande_mail::caldav::CaldavClient;
use lavande_mail::config::{AccountConfig, AuthConfig};
use lavande_mail::gcal::GcalClient;
use lavande_mail::ics::{parse_events, ExternalEvent, MAX_ICS_BYTES};
use lavande_mail::oauth::GOOGLE_TOKEN_ENDPOINT;
use lavande_mail_api::calendar_sources::CalendarSource;
use lavande_mail_api::error::ApiError;
use lavande_mail_api::events::Event;
use lavande_mail_api::widget_agenda::WidgetEvent;

use crate::db::{now_seconds, store_error, AgendaCacheRow};
use crate::state::ServerState;

/// Quinze minutes : un agenda ne change pas d'une minute à l'autre, et un
/// fournisseur interrogé plus souvent finirait par limiter le débit du compte.
const REFRESH_INTERVAL: Duration = Duration::from_secs(15 * 60);

/// Fenêtre demandée à Google : le mois écoulé (un rendez-vous d'hier peut encore
/// bouger) et les deux mois à venir, ce que le widget affiche et annonce.
const WINDOW_BEFORE_DAYS: i64 = 30;
const WINDOW_AFTER_DAYS: i64 = 60;

/// Espace de noms d'une source Google dans le cache : les calendriers d'un même
/// compte sont plusieurs sources, et leurs identifiants ne sont uniques qu'à
/// l'intérieur de Google.
const GOOGLE_SOURCE_PREFIX: &str = "google";

/// Espace de noms d'un abonnement ICS : le cache ne connaît que des sources, et
/// l'identifiant d'une définition ne dit pas d'où elle vient.
const ICS_SOURCE_PREFIX: &str = "ics";

/// Au-delà, un compte qui collectionne les abonnements ferait durer un passage
/// plus longtemps que l'intervalle qui les sépare.
const MAX_ICS_SOURCES: usize = 50;

/// Une URL d'abonnement répond ou ne répond pas : au-delà de vingt secondes,
/// c'est un serveur en panne, et le cache précédent vaut mieux qu'une attente.
const ICS_TIMEOUT: Duration = Duration::from_secs(20);

/// Une liste de définitions tient dans une requête, comme les préférences : le
/// client y décrit ses agendas, il n'y transporte pas leurs événements.
const DEFINITIONS_MAX_BYTES: usize = 256 * 1024;

pub fn router() -> Router<Arc<ServerState>> {
    Router::new()
        .route("/api/calendar/events", get(events))
        .route("/api/calendar/refresh", post(refresh))
        .route(
            "/api/calendar/definitions",
            get(definitions).put(put_definitions),
        )
}

/// Le cache tel qu'il est : chaque source avec sa date de dernière lecture
/// réussie, pour que le client sache ce qu'il lit.
async fn events(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let rows = state.db.agenda_cache().map_err(store_error)?;
    let mut sources = Vec::with_capacity(rows.len());
    for row in &rows {
        let cached: Value = serde_json::from_str(&row.events).map_err(|error| {
            ApiError::internal(
                "store",
                format!(
                    "cache d'agenda illisible pour « {} » : {error}",
                    row.source_id
                ),
            )
        })?;
        sources.push(json!({
            "id": row.source_id,
            "name": row.name,
            "kind": row.kind,
            "refreshed_at": row.refreshed_at,
            "events": cached,
        }));
    }
    Ok(Json(json!({ "sources": sources })))
}

/// Rafraîchit toutes les sources maintenant : c'est ce que demande un client qui
/// vient d'ajouter un calendrier et ne veut pas attendre le prochain passage du
/// worker.
async fn refresh(State(state): State<Arc<ServerState>>) -> Json<Value> {
    let report = refresh_all(&state).await;
    Json(json!({ "refreshed": report.refreshed }))
}

/// La liste de calendriers que le client a définie, `[]` quand rien n'a encore
/// été enregistré : un client qui arrive sur un serveur neuf reçoit une liste
/// vide, pas une erreur.
async fn definitions(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let stored = state.db.calendar_definitions().map_err(store_error)?;
    Ok(Json(json!({
        "initialized": stored.is_some(),
        "definitions": stored_definitions(stored)?
    })))
}

/// Les définitions relues : un document écrit par d'autres mains qu'un `PUT`
/// valide est signalé plutôt que remplacé par une liste vide, qui ferait
/// disparaître les calendriers du client sans raison.
fn stored_definitions(stored: Option<String>) -> Result<Vec<Value>, ApiError> {
    let Some(document) = stored else {
        return Ok(Vec::new());
    };
    serde_json::from_str(&document).map_err(|error| {
        ApiError::internal(
            "store",
            format!("définitions de calendriers illisibles : {error}"),
        )
    })
}

#[derive(Deserialize)]
struct DefinitionsBody {
    /// Facultatif au sens de `serde` : un corps sans `definitions` doit rendre
    /// l'enveloppe `{error, kind}` du reste de l'API.
    definitions: Option<Value>,
}

/// Remplace la liste entière : deux clients qui écrivent en même temps doivent
/// voir le dernier gagner, pas un mélange de leurs calendriers.
async fn put_definitions(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<DefinitionsBody>,
) -> Result<Json<Value>, ApiError> {
    let (definitions, serialized) = checked_definitions(body.definitions)?;
    state
        .db
        .set_calendar_definitions(&serialized, now_seconds())
        .map_err(store_error)?;
    state.mail.events().publish(Event {
        kind: "calendars-updated",
        account_id: String::new(),
        folder_path: String::new(),
        report: None,
        new_mails: Vec::new(),
    });
    Ok(Json(json!({ "definitions": definitions })))
}

/// Définitions validées, avec leur forme sérialisée et écrite telle qu'elle : le
/// contrôle porte sur ce qui sera réellement stocké.
fn checked_definitions(body: Option<Value>) -> Result<(Vec<Value>, String), ApiError> {
    let document =
        body.ok_or_else(|| ApiError::bad_request("config", "il manque « definitions »"))?;
    let definitions = document
        .as_array()
        .ok_or_else(|| ApiError::bad_request("config", "« definitions » doit être un tableau"))?
        .clone();
    let serialized = document.to_string();
    if serialized.len() > DEFINITIONS_MAX_BYTES {
        return Err(ApiError::bad_request(
            "config",
            format!(
                "définitions trop volumineuses : {} octets, {DEFINITIONS_MAX_BYTES} au plus",
                serialized.len()
            ),
        ));
    }
    for (index, definition) in definitions.iter().enumerate() {
        checked_definition(index, definition)?;
    }
    Ok((definitions, serialized))
}

/// Seuls `id`, `name` et `tone` sont contrôlés : le reste de la définition
/// (source, options d'affichage) appartient au client, et une source qui gagne
/// un champ ne doit pas exiger un redéploiement de l'hôte.
fn checked_definition(index: usize, definition: &Value) -> Result<(), ApiError> {
    let position = index + 1;
    let identifiant = definition.get("id").and_then(Value::as_str);
    if !identifiant.is_some_and(|id| !id.trim().is_empty()) {
        return Err(ApiError::bad_request(
            "config",
            format!("définition {position} : « id » absent ou vide"),
        ));
    }
    if !definition.get("name").is_some_and(Value::is_string) {
        return Err(ApiError::bad_request(
            "config",
            format!("définition {position} : « name » absent"),
        ));
    }
    if !definition.get("tone").is_some_and(Value::is_number) {
        return Err(ApiError::bad_request(
            "config",
            format!("définition {position} : « tone » absent"),
        ));
    }
    if let Some(source) = definition.get("source") {
        if source.get("kind").and_then(Value::as_str) == Some(ICS_SOURCE_PREFIX) {
            if let Some(url) = source
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|url| !url.is_empty())
            {
                if !is_http_url(url) {
                    return Err(ApiError::bad_request(
                        "config",
                        format!("définition {position} : URL ICS invalide (http ou https attendu)"),
                    ));
                }
            }
        }
    }
    Ok(())
}

fn is_http_url(raw: &str) -> bool {
    url::Url::parse(raw)
        .map(|parsed| matches!(parsed.scheme(), "http" | "https") && parsed.has_host())
        .unwrap_or(false)
}

/// Worker du cache d'agenda : un passage immédiat au démarrage (pour que le
/// premier client trouve un agenda), puis toutes les [`REFRESH_INTERVAL`].
pub fn spawn_poller(state: Arc<ServerState>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(REFRESH_INTERVAL);
        // Un serveur arrêté un moment ne doit pas rattraper les passages manqués
        // en rafale : un seul rafraîchissement suffit à remettre le cache à jour.
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            ticker.tick().await;
            let report = refresh_all(&state).await;
            tracing::debug!(
                sources = report.refreshed,
                changed = report.changed,
                "cache d'agenda rafraîchi"
            );
        }
    })
}

/// Ce qu'un passage a produit : le nombre de sources relues avec succès, et si
/// le cache a changé — c'est ce dernier point qui décide de l'événement SSE.
struct RefreshReport {
    refreshed: usize,
    changed: bool,
}

/// Relit toutes les sources : CalDAV de `calendars.json`, les calendriers des
/// comptes Google, puis les abonnements ICS des définitions du client. Une
/// source qui échoue est journalisée et laissée telle quelle, les autres
/// rafraîchissent quand même ; une source retirée de la configuration est purgée
/// du cache pour ne pas survivre dans l'agenda ni le widget.
async fn refresh_all(state: &Arc<ServerState>) -> RefreshReport {
    let Ok(_guard) = state.calendar_refresh_lock.try_lock() else {
        return RefreshReport {
            refreshed: 0,
            changed: false,
        };
    };
    // Sans l'état précédent, chaque source sera vue comme modifiée : le cache est
    // quand même relu (c'est ce qui compte), et l'événement SSE annonce un
    // changement qui a bien eu lieu.
    let mut known: HashMap<String, String> = HashMap::new();
    let mut cached_kinds: Vec<(String, String)> = Vec::new();
    match state.db.agenda_cache() {
        Ok(rows) => {
            for row in rows {
                cached_kinds.push((row.source_id.clone(), row.kind));
                known.insert(row.source_id, row.events);
            }
        }
        Err(error) => {
            tracing::warn!(%error, "cache d'agenda illisible, comparaison impossible");
        }
    }
    let mut report = RefreshReport {
        refreshed: 0,
        changed: false,
    };
    match state.mail.calendar_sources() {
        Ok(sources) => {
            let active: HashSet<&str> = sources.iter().map(|source| source.id.as_str()).collect();
            for source in &sources {
                refresh_caldav_source(state, source, &mut known, &mut report).await;
            }
            purge_missing(
                state,
                &cached_kinds,
                "caldav",
                |id| active.contains(id),
                &mut report,
            );
        }
        Err(error) => tracing::warn!(
            error = error.message(),
            "sources CalDAV illisibles, cache d'agenda partiel"
        ),
    }
    match state.mail.accounts().await {
        Ok(accounts) => {
            let google: Vec<&AccountConfig> = accounts
                .iter()
                .filter(|account| google_account(account))
                .collect();
            let active_accounts: HashSet<&str> =
                google.iter().map(|account| account.id.as_str()).collect();
            let mut active_google_ids: HashMap<String, HashSet<String>> = HashMap::new();
            for account in &google {
                if let Some(ids) =
                    refresh_google_account(state, account, &mut known, &mut report).await
                {
                    active_google_ids.insert(account.id.clone(), ids);
                }
            }
            purge_missing(
                state,
                &cached_kinds,
                GOOGLE_SOURCE_PREFIX,
                |id| {
                    let Some(rest) = id.strip_prefix("google:") else {
                        return false;
                    };
                    let Some((account_id, _)) = rest.split_once(':') else {
                        return false;
                    };
                    if !active_accounts.contains(account_id) {
                        return false;
                    }
                    // Si le listing du compte a échoué, on conserve son cache daté.
                    match active_google_ids.get(account_id) {
                        Some(ids) => ids.contains(id),
                        None => true,
                    }
                },
                &mut report,
            );
        }
        Err(error) => tracing::warn!(
            error = error.message(),
            "comptes illisibles, calendriers Google non rafraîchis"
        ),
    }
    refresh_ics_sources(state, &cached_kinds, &mut known, &mut report).await;
    if report.changed {
        state.mail.events().publish(Event {
            kind: "calendar-updated",
            account_id: String::new(),
            folder_path: String::new(),
            report: None,
            new_mails: Vec::new(),
        });
    }
    report
}

/// Purge les sources d'un `kind` qui ne figurent plus dans la configuration
/// active (seulement quand le listing correspondant a réussi).
fn purge_missing(
    state: &ServerState,
    cached_kinds: &[(String, String)],
    kind: &str,
    keep: impl Fn(&str) -> bool,
    report: &mut RefreshReport,
) {
    for (source_id, row_kind) in cached_kinds {
        if row_kind != kind || keep(source_id) {
            continue;
        }
        match state.db.delete_agenda_source(source_id) {
            Ok(true) => report.changed = true,
            Ok(false) => {}
            Err(error) => tracing::warn!(source = %source_id, %error, "source obsolète non purgée"),
        }
    }
}

/// Une source CalDAV de `calendars.json` : identifiants du coffre (ou du compte
/// lié), puis lecture de la collection nommée — toutes les collections
/// découvertes quand la source n'en nomme aucune.
async fn refresh_caldav_source(
    state: &Arc<ServerState>,
    source: &CalendarSource,
    known: &mut HashMap<String, String>,
    report: &mut RefreshReport,
) {
    let (username, password) = match state.mail.calendar_credentials(&source.id).await {
        Ok(credentials) => credentials,
        Err(error) => {
            tracing::warn!(
                source = %source.id,
                error = error.message(),
                "identifiants CalDAV indisponibles, source ignorée"
            );
            return;
        }
    };
    let client = match CaldavClient::new(&source.url, &username, &password) {
        Ok(client) => client,
        Err(error) => {
            tracing::warn!(source = %source.id, %error, "client CalDAV impossible");
            return;
        }
    };
    let events = match client.events(source.calendar_href.as_deref()).await {
        Ok(events) => events,
        Err(error) => {
            tracing::warn!(source = %source.id, %error, "lecture CalDAV en échec, cache conservé");
            return;
        }
    };
    store_source(
        state,
        &source.id,
        &source.name,
        "caldav",
        &events,
        known,
        report,
    );
}

/// Les calendriers d'un compte Google : chaque calendrier listé devient une
/// source du cache, relue sur la fenêtre `now-30j … now+60j`. Rend les
/// identifiants encore présents chez Google quand le listing a réussi.
async fn refresh_google_account(
    state: &Arc<ServerState>,
    account: &AccountConfig,
    known: &mut HashMap<String, String>,
    report: &mut RefreshReport,
) -> Option<HashSet<String>> {
    let mut client = match GcalClient::new(account) {
        Ok(client) => client,
        Err(error) => {
            tracing::warn!(account = %account.id, %error, "client Google Calendar impossible");
            return None;
        }
    };
    let calendars = match client.calendars().await {
        Ok(calendars) => calendars,
        Err(error) => {
            tracing::warn!(account = %account.id, %error, "calendriers Google illisibles");
            return None;
        }
    };
    let mut active_ids = HashSet::with_capacity(calendars.len());
    let now = Utc::now();
    let time_min = (now - chrono::Duration::days(WINDOW_BEFORE_DAYS))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let time_max = (now + chrono::Duration::days(WINDOW_AFTER_DAYS))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    for calendar in &calendars {
        let source_id = format!("{GOOGLE_SOURCE_PREFIX}:{}:{}", account.id, calendar.id);
        active_ids.insert(source_id.clone());
        let events = match client
            .events(&calendar.id, Some(&time_min), Some(&time_max))
            .await
        {
            Ok(events) => events,
            Err(error) => {
                tracing::warn!(
                    account = %account.id,
                    calendar = %calendar.id,
                    %error,
                    "lecture Google en échec, cache conservé"
                );
                continue;
            }
        };
        let name = match calendar.summary.trim() {
            "" => calendar.id.clone(),
            summary => summary.to_string(),
        };
        store_source(state, &source_id, &name, "google", &events, known, report);
    }
    Some(active_ids)
}

/// Un abonnement ICS : la définition ne porte que l'URL et le nom, que le cache
/// reprend pour que le client lise ses agendas au même endroit.
struct IcsSource {
    id: String,
    name: String,
    url: String,
}

/// Abonnements ICS trouvés dans les définitions du client. Rend `None` si les
/// définitions sont illisibles (dans ce cas on ne purge pas le cache).
fn ics_sources(state: &Arc<ServerState>) -> Option<Vec<IcsSource>> {
    let definitions = match state
        .db
        .calendar_definitions()
        .map_err(store_error)
        .and_then(stored_definitions)
    {
        Ok(definitions) => definitions,
        Err(error) => {
            tracing::warn!(
                error = error.message(),
                "définitions de calendriers illisibles, ICS non relus"
            );
            return None;
        }
    };
    Some(
        definitions
            .iter()
            .filter_map(ics_source)
            .take(MAX_ICS_SOURCES)
            .collect(),
    )
}

/// Une définition n'est un abonnement que si sa source le dit : une source
/// CalDAV ou Google est déjà relue par son propre client, et une source locale
/// vit sur l'appareil.
fn ics_source(definition: &Value) -> Option<IcsSource> {
    let source = definition.get("source")?;
    if source.get("kind")?.as_str()? != "ics" {
        return None;
    }
    let url = source.get("url")?.as_str()?.trim();
    if url.is_empty() || !is_http_url(url) {
        return None;
    }
    Some(IcsSource {
        id: definition.get("id")?.as_str()?.to_string(),
        name: definition
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or(url)
            .to_string(),
        url: url.to_string(),
    })
}

/// Identifiant de la source dans le cache : le préfixe dit d'où elle vient, et
/// une définition ICS ne peut pas recouvrir une source CalDAV de même nom.
fn ics_source_id(id: &str) -> String {
    format!("{ICS_SOURCE_PREFIX}:{id}")
}

/// Relit les abonnements ICS. L'URL vient de l'utilisateur, d'où le client HTTP
/// borné en temps comme en taille : un calendrier au-delà de [`MAX_ICS_BYTES`]
/// n'est pas de ceux qu'on affiche, et un serveur muet ne retient pas le cycle.
async fn refresh_ics_sources(
    state: &Arc<ServerState>,
    cached_kinds: &[(String, String)],
    known: &mut HashMap<String, String>,
    report: &mut RefreshReport,
) {
    let Some(sources) = ics_sources(state) else {
        return;
    };
    let active: HashSet<String> = sources
        .iter()
        .map(|source| ics_source_id(&source.id))
        .collect();
    purge_missing(
        state,
        cached_kinds,
        ICS_SOURCE_PREFIX,
        |id| active.contains(id),
        report,
    );
    if sources.is_empty() {
        return;
    }
    let client = match reqwest::Client::builder()
        .timeout(ICS_TIMEOUT)
        .user_agent(concat!("Lavande/", env!("CARGO_PKG_VERSION")))
        .build()
    {
        Ok(client) => client,
        Err(error) => {
            tracing::warn!(%error, "client HTTP des abonnements ICS impossible");
            return;
        }
    };
    for source in &sources {
        let body = match fetch_ics(&client, &source.url).await {
            Ok(body) => body,
            Err(error) => {
                tracing::warn!(
                    source = %source.id,
                    url = %source.url,
                    %error,
                    "lecture ICS en échec, cache conservé"
                );
                continue;
            }
        };
        let events = match parse_events(&body, Some(&source.id)) {
            Ok(events) => events,
            Err(error) => {
                tracing::warn!(
                    source = %source.id,
                    %error,
                    "abonnement ICS illisible, cache conservé"
                );
                continue;
            }
        };
        store_source(
            state,
            &ics_source_id(&source.id),
            &source.name,
            ICS_SOURCE_PREFIX,
            &events,
            known,
            report,
        );
    }
}

/// Le corps d'un abonnement, lu par morceaux pour que la borne tienne même
/// quand le serveur d'en face n'annonce pas de `Content-Length`.
async fn fetch_ics(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let mut response = client
        .get(url)
        .send()
        .await
        .map_err(|error| format!("requête impossible : {error}"))?;
    if !response.status().is_success() {
        return Err(format!("réponse {}", response.status()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("corps illisible : {error}"))?
    {
        if body.len() + chunk.len() > MAX_ICS_BYTES {
            return Err(format!(
                "calendrier trop volumineux : plus de {MAX_ICS_BYTES} octets"
            ));
        }
        body.extend_from_slice(&chunk);
    }
    String::from_utf8(body).map_err(|error| format!("corps non UTF-8 : {error}"))
}

/// Événements d'une ligne du cache d'agenda. Un cache illisible est une panne
/// serveur : le widget comme les analyses ne doivent pas le prendre pour un
/// agenda vide.
pub(crate) fn cached_events(row: &AgendaCacheRow) -> Result<Vec<ExternalEvent>, ApiError> {
    serde_json::from_str(&row.events).map_err(|error| {
        ApiError::internal(
            "store",
            format!(
                "cache d'agenda illisible pour « {} » : {error}",
                row.source_id
            ),
        )
    })
}

/// Écrit une source relue avec succès et note si son contenu a changé. La
/// comparaison porte sur le JSON déjà écrit : c'est exactement ce que le client
/// a lu la dernière fois.
fn store_source(
    state: &Arc<ServerState>,
    source_id: &str,
    name: &str,
    kind: &str,
    events: &[ExternalEvent],
    known: &mut HashMap<String, String>,
    report: &mut RefreshReport,
) {
    let serialized = match serde_json::to_string(events) {
        Ok(serialized) => serialized,
        Err(error) => {
            tracing::warn!(source = source_id, %error, "événements non sérialisés");
            return;
        }
    };
    if known.get(source_id) != Some(&serialized) {
        report.changed = true;
        known.insert(source_id.to_string(), serialized.clone());
    }
    if let Err(error) =
        state
            .db
            .upsert_agenda_source(source_id, name, kind, &serialized, now_seconds())
    {
        tracing::warn!(source = source_id, %error, "cache d'agenda non écrit");
        return;
    }
    report.refreshed += 1;
}

/// Un calendrier Google se reconnaît à son point de terminaison de jeton : un
/// compte OAuth2 d'un autre fournisseur n'a pas d'agenda à interroger ici.
fn google_account(account: &AccountConfig) -> bool {
    match &account.auth {
        AuthConfig::OAuth2 { token_endpoint, .. } => token_endpoint
            .trim()
            .trim_end_matches('/')
            .eq_ignore_ascii_case(GOOGLE_TOKEN_ENDPOINT),
        AuthConfig::Password { .. } => false,
    }
}

/// Événement de cache converti en événement de widget (`widget_agenda`) : le
/// widget ne connaît que des instants Unix, l'agenda externe des heures locales.
pub fn widget_event(source: &str, event: &ExternalEvent) -> Option<WidgetEvent> {
    let date = NaiveDate::parse_from_str(event.date.trim(), "%Y-%m-%d").ok()?;
    let utc = event
        .timezone
        .as_deref()
        .is_some_and(|timezone| timezone.trim().eq_ignore_ascii_case("UTC"));
    let (start, end) = match event.start.as_deref().and_then(parse_time) {
        Some(start_time) => {
            let start = instant(date, start_time, utc);
            let end = match event.end.as_deref().and_then(parse_time) {
                // Une heure de fin antérieure à celle du début désigne la nuit :
                // le rendez-vous se termine le lendemain.
                Some(end_time) => {
                    let end = instant(date, end_time, utc);
                    if end <= start {
                        instant(date.succ_opt()?, end_time, utc)
                    } else {
                        end
                    }
                }
                // Sans `DTEND`, une heure est la durée convenue par défaut.
                None => start + 3_600,
            };
            (start, end)
        }
        // Journée entière : de minuit local à minuit local.
        None => {
            let start = instant(date, NaiveTime::MIN, utc);
            (start, instant(date.succ_opt()?, NaiveTime::MIN, utc))
        }
    };
    let mut id = match event
        .uid
        .as_deref()
        .map(str::trim)
        .filter(|uid| !uid.is_empty())
    {
        Some(uid) => format!("{source}:{uid}"),
        // Deux sources peuvent omettre l'UID : le créneau et la source suffisent
        // alors à distinguer les occurrences d'une même journée.
        None => format!(
            "{source}:{}:{}",
            event.date.trim(),
            event.start.as_deref().unwrap_or("all-day")
        ),
    };
    if let Some(occurrence) = event.recurrence_id.as_deref().filter(|id| !id.is_empty()) {
        id.push('@');
        id.push_str(occurrence);
    }
    Some(WidgetEvent {
        id,
        title: event.title.clone(),
        start,
        end,
        calendar: source.to_string(),
        // Aucune couleur d'agenda dans le cache : l'accent de l'interface.
        tone: 0,
        location: event.location.clone(),
    })
}

/// Bornes du jour local courant, en secondes Unix. Le lendemain est calculé
/// séparément : un changement d'heure ne fait pas 86 400 secondes, et le widget
/// ne doit pas ranger le rendez-vous de 23 h du lendemain dans la journée.
pub fn today_bounds(today: NaiveDate) -> (i64, i64) {
    let start = instant(today, NaiveTime::MIN, false);
    let end = match today.succ_opt() {
        Some(tomorrow) => instant(tomorrow, NaiveTime::MIN, false),
        None => start + 86_400,
    };
    (start, end)
}

fn parse_time(value: &str) -> Option<NaiveTime> {
    NaiveTime::parse_from_str(value.trim(), "%H:%M").ok()
}

/// Instant d'une heure locale, ou UTC quand le `TZID` le dit. Un `TZID` nommé
/// n'est pas résolu — le serveur n'embarque pas de base de fuseaux — et l'heure
/// est alors lue dans le fuseau local de l'hôte : c'est exact tant que le serveur
/// et l'agenda partagent le même fuseau, le cas d'un hôte personnel unique.
fn instant(date: NaiveDate, time: NaiveTime, utc: bool) -> i64 {
    let naive = date.and_time(time);
    if utc {
        return naive.and_utc().timestamp();
    }
    // `earliest` tranche l'heure doublée d'un passage à l'heure d'hiver, et sert
    // de repli pour l'heure inexistante du passage à l'heure d'été.
    Local
        .from_local_datetime(&naive)
        .earliest()
        .map(|moment| moment.timestamp())
        .unwrap_or_else(|| naive.and_utc().timestamp())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(date: &str, start: Option<&str>, end: Option<&str>) -> ExternalEvent {
        ExternalEvent {
            uid: Some("uid-1".to_string()),
            title: "Réunion".to_string(),
            date: date.to_string(),
            start: start.map(str::to_string),
            end: end.map(str::to_string),
            all_day: start.is_none(),
            timezone: None,
            location: Some("Bureau".to_string()),
            ..ExternalEvent::default()
        }
    }

    #[test]
    fn un_evenement_utc_garde_son_creneau() {
        let mut utc = event("2026-12-01", Some("09:00"), Some("10:30"));
        utc.timezone = Some("UTC".to_string());
        let widget = widget_event("Agenda", &utc).expect("conversion");
        // 2026-12-01 09:00 UTC, sans dépendre du fuseau de la machine de test.
        assert_eq!(widget.start, 1_796_115_600);
        assert_eq!(widget.end, 1_796_121_000);
        assert_eq!(widget.calendar, "Agenda");
        assert_eq!(widget.location.as_deref(), Some("Bureau"));
        assert_eq!(widget.tone, 0);
        assert_eq!(widget.id, "Agenda:uid-1");
    }

    #[test]
    fn un_evenement_sans_fin_dure_une_heure() {
        let widget =
            widget_event("Agenda", &event("2026-12-01", Some("09:00"), None)).expect("conversion");
        assert_eq!(widget.end - widget.start, 3_600);
    }

    #[test]
    fn une_journee_entiere_dure_24_heures() {
        let widget = widget_event("Agenda", &event("2026-12-01", None, None)).expect("conversion");
        assert_eq!(widget.end - widget.start, 86_400);
    }

    #[test]
    fn une_fin_avant_le_debut_passe_au_lendemain() {
        let widget = widget_event("Agenda", &event("2026-12-01", Some("23:00"), Some("01:00")))
            .expect("conversion");
        assert_eq!(widget.end - widget.start, 7_200);
    }

    #[test]
    fn un_evenement_sans_uid_se_distingue_par_son_creneau() {
        let mut without_uid = event("2026-12-01", Some("09:00"), None);
        without_uid.uid = None;
        let other = widget_event("Agenda", &without_uid).expect("conversion");
        assert_eq!(other.id, "Agenda:2026-12-01:09:00");
        let mut afternoon = without_uid.clone();
        afternoon.start = Some("14:00".to_string());
        assert_ne!(
            widget_event("Agenda", &afternoon).expect("conversion").id,
            other.id
        );
    }

    #[test]
    fn une_date_illisible_est_ignoree() {
        assert!(widget_event("Agenda", &event("demain", Some("09:00"), None)).is_none());
        assert!(widget_event("Agenda", &event("2026-02-31", Some("09:00"), None)).is_none());
    }

    /// Le jour suivant commence où le précédent s'arrête : la borne haute n'est
    /// pas « minuit + 24 h », qui raterait les rendez-vous du soir d'un jour de
    /// changement d'heure.
    #[test]
    fn le_jour_local_se_succede_sans_trou() {
        let today = NaiveDate::from_ymd_opt(2026, 6, 15).expect("date");
        let (start, end) = today_bounds(today);
        assert!(end > start, "bornes du jour inversées");
        let (next_start, _) = today_bounds(today.succ_opt().expect("lendemain"));
        assert_eq!(next_start, end);
    }

    #[test]
    fn une_definition_valide_se_relit_telle_quelle() {
        let definition = json!({
            "id": "perso",
            "name": "Perso",
            "tone": 2,
            "source": { "kind": "ics", "url": "https://exemple.test/perso.ics" },
            "inconnu": [1, 2],
        });
        let (definitions, serialized) =
            checked_definitions(Some(json!([definition.clone()]))).expect("définitions valides");
        assert_eq!(definitions, vec![definition.clone()]);
        assert_eq!(
            serialized,
            json!([definition]).to_string(),
            "le JSON du client est écrit tel quel"
        );
    }

    #[test]
    fn une_liste_qui_n_est_pas_un_tableau_est_refusee() {
        for body in [None, Some(json!({ "id": "perso" })), Some(json!("perso"))] {
            let error = checked_definitions(body).expect_err("refus");
            assert_eq!(error.status(), axum::http::StatusCode::BAD_REQUEST);
            assert_eq!(error.kind(), "config");
        }
    }

    #[test]
    fn une_definition_incomplete_est_refusee() {
        for incomplete in [
            json!({ "name": "Perso", "tone": 1 }),
            json!({ "id": "  ", "name": "Perso", "tone": 1 }),
            json!({ "id": "perso", "tone": 1 }),
            json!({ "id": "perso", "name": "Perso" }),
            json!({ "id": "perso", "name": "Perso", "tone": "chaud" }),
        ] {
            let error = checked_definitions(Some(json!([incomplete]))).expect_err("refus");
            assert_eq!(error.status(), axum::http::StatusCode::BAD_REQUEST);
            assert_eq!(error.kind(), "config");
        }
    }

    #[test]
    fn au_dela_de_256_ko_les_definitions_sont_refusees() {
        let fitting =
            json!([{ "id": "perso", "name": "a".repeat(DEFINITIONS_MAX_BYTES - 64), "tone": 1 }]);
        checked_definitions(Some(fitting)).expect("juste sous la borne");
        let oversized =
            json!([{ "id": "perso", "name": "a".repeat(DEFINITIONS_MAX_BYTES), "tone": 1 }]);
        let error = checked_definitions(Some(oversized)).expect_err("au-delà de la borne");
        assert_eq!(error.status(), axum::http::StatusCode::BAD_REQUEST);
        assert_eq!(error.kind(), "config");
    }

    #[test]
    fn seul_un_abonnement_ics_avec_url_devient_une_source() {
        let definition =
            |source: Value| json!({ "id": "perso", "name": "Perso", "tone": 1, "source": source });
        let abonnement = ics_source(&definition(
            json!({ "kind": "ics", "url": " https://exemple.test/a.ics " }),
        ))
        .expect("abonnement");
        assert_eq!(abonnement.id, "perso");
        assert_eq!(abonnement.name, "Perso");
        assert_eq!(abonnement.url, "https://exemple.test/a.ics");
        assert_eq!(ics_source_id(&abonnement.id), "ics:perso");
        for ignored in [
            json!({ "kind": "local" }),
            json!({ "kind": "ics" }),
            json!({ "kind": "ics", "url": "   " }),
            json!({ "kind": "caldav", "sourceId": "pro" }),
            json!({ "kind": "google", "accountId": "a", "calendarId": "b" }),
        ] {
            assert!(
                ics_source(&definition(ignored.clone())).is_none(),
                "{ignored} n'est pas un abonnement ICS"
            );
        }
    }
}
