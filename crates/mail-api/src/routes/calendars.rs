//! `/api/calendars`: import en lecture seule d'un calendrier iCalendar, collé
//! dans le corps de la requête ou téléchargé par le démon depuis une URL, accès
//! CalDAV en lecture et en écriture et lecture des calendriers Google d'un
//! compte OAuth2.
//!
//! Une source CalDAV persistée garde son URL et son nom dans `calendars.json`
//! et ses identifiants dans le coffre de secrets : ils ne repassent jamais par
//! une réponse ni par une ligne de journal. Une écriture vise la collection
//! nommée par la source, ou son unique calendrier découvert. Une source liée à
//! un compte mail (`/sources/from-account`) n'a pas de secret propre : elle
//! emprunte le mot de passe du compte, celui que Zimbra demande en Basic.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::routing::{get, patch, post, put};
use axum::{Json, Router};
use lavande_mail::caldav::{CaldavClient, CalendarCollection};
use lavande_mail::config::AuthConfig;
use lavande_mail::error::MailError;
use lavande_mail::gcal::{GcalClient, GoogleCalendar};
use lavande_mail::ics::{address_of, event_uid, parse_events, ExternalEvent, MAX_ICS_BYTES};
use serde::{Deserialize, Serialize};

use crate::calendar_sources::CalendarSource;
use crate::dto::ApiJson;
use crate::error::ApiError;
use crate::secrets::AccountSecrets;
use crate::state::AppState;

/// A calendar server that never answers must not hold a request open.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REDIRECTS: usize = 10;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/calendars/ics", post(import))
        .route("/api/calendars/caldav/discover", post(caldav_discover))
        .route("/api/calendars/caldav/events", post(caldav_events))
        .route(
            "/api/calendars/caldav/sources",
            get(list_sources).post(add_source),
        )
        .route(
            "/api/calendars/caldav/sources/from-account",
            post(add_source_from_account),
        )
        .route(
            "/api/calendars/caldav/sources/{id}",
            patch(update_source).delete(remove_source),
        )
        .route(
            "/api/calendars/caldav/sources/{id}/collections",
            get(source_collections),
        )
        .route(
            "/api/calendars/caldav/collections",
            post(caldav_collections),
        )
        .route(
            "/api/accounts/{id}/caldav/collections",
            get(account_collections),
        )
        .route(
            "/api/calendars/caldav/sources/{id}/events",
            post(source_events),
        )
        .route(
            "/api/calendars/caldav/sources/{id}/events/create",
            post(source_event_create),
        )
        .route(
            "/api/calendars/caldav/sources/{id}/events/{uid}",
            put(source_event_update).delete(source_event_delete),
        )
        .route(
            "/api/calendars/google/{account_id}/calendars",
            get(google_calendars),
        )
        .route(
            "/api/calendars/google/{account_id}/events",
            post(google_events),
        )
}

/// Credentials of a one-shot call: the stateless setup routes never store
/// them, the sources routes put them in the secret store.
#[derive(Deserialize)]
struct CaldavRequest {
    url: String,
    username: String,
    password: String,
    /// Collection to read; every discovered calendar when absent.
    #[serde(default)]
    calendar_href: Option<String>,
}

impl CaldavRequest {
    fn client(&self) -> Result<CaldavClient, ApiError> {
        let url = self.url.trim();
        if url.is_empty() {
            return Err(ApiError::bad_request("caldav", "il manque « url »"));
        }
        let username = self.username.trim();
        if username.is_empty() {
            return Err(ApiError::bad_request("caldav", "il manque « username »"));
        }
        if self.password.is_empty() {
            return Err(ApiError::bad_request("caldav", "il manque « password »"));
        }
        Ok(CaldavClient::new(url, username, &self.password)?)
    }
}

async fn caldav_discover(
    ApiJson(request): ApiJson<CaldavRequest>,
) -> Result<Json<Vec<CalendarCollection>>, ApiError> {
    let collections = request.client()?.discover().await?;
    tracing::debug!(
        calendars = collections.len(),
        "calendriers CalDAV découverts"
    );
    Ok(Json(collections))
}

async fn caldav_events(
    ApiJson(request): ApiJson<CaldavRequest>,
) -> Result<Json<Vec<ExternalEvent>>, ApiError> {
    let client = request.client()?;
    let events = client.events(request.calendar_href.as_deref()).await?;
    tracing::debug!(events = events.len(), "événements CalDAV récupérés");
    Ok(Json(events))
}

/// Calendars of a Google account already connected: the refresh token of the
/// account is the only credential, none travels in the request.
async fn google_calendars(
    Path(account_id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<GoogleCalendar>>, ApiError> {
    let account = state.account(&account_id).await?;
    let mut client = GcalClient::new(&account)?;
    let calendars = client.calendars().await?;
    tracing::debug!(
        account = %account_id,
        calendars = calendars.len(),
        "calendriers Google listés"
    );
    Ok(Json(calendars))
}

#[derive(Deserialize)]
struct GoogleEventsRequest {
    calendar_id: String,
    /// RFC 3339 bounds of the window; Google defaults them when absent.
    #[serde(default)]
    time_min: Option<String>,
    #[serde(default)]
    time_max: Option<String>,
}

async fn google_events(
    Path(account_id): Path<String>,
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<GoogleEventsRequest>,
) -> Result<Json<Vec<ExternalEvent>>, ApiError> {
    let calendar_id = request.calendar_id.trim();
    if calendar_id.is_empty() {
        return Err(ApiError::bad_request("gcal", "il manque « calendar_id »"));
    }
    let time_min = trimmed(request.time_min);
    let time_max = trimmed(request.time_max);
    let account = state.account(&account_id).await?;
    let mut client = GcalClient::new(&account)?;
    let events = client
        .events(calendar_id, time_min.as_deref(), time_max.as_deref())
        .await?;
    tracing::debug!(
        account = %account_id,
        events = events.len(),
        "événements Google récupérés"
    );
    Ok(Json(events))
}

/// Credentials travel once, in the body: they end up in the secret store.
#[derive(Deserialize)]
struct SourceRequest {
    #[serde(flatten)]
    credentials: CaldavRequest,
    /// Label of the source; defaults to the host of the URL.
    #[serde(default)]
    name: Option<String>,
}

async fn list_sources(
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<CalendarSource>>, ApiError> {
    Ok(Json(state.calendar_sources()?))
}

/// Nothing is stored unless the server answers: the collection named by
/// `calendar_href` is read, every discovered calendar otherwise.
async fn add_source(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<SourceRequest>,
) -> Result<(StatusCode, Json<CalendarSource>), ApiError> {
    let client = request.credentials.client()?;
    let calendar_href = trimmed(request.credentials.calendar_href);
    match calendar_href.as_deref() {
        Some(href) => {
            let events = client.events(Some(href)).await?;
            tracing::debug!(events = events.len(), "calendrier CalDAV lu à l'ajout");
        }
        None => {
            let calendars = client.discover().await?;
            tracing::debug!(calendars = calendars.len(), "source CalDAV découverte");
        }
    }
    let url = request.credentials.url.trim().to_string();
    let name = match trimmed(request.name) {
        Some(name) => name,
        None => host(&url)?,
    };
    let credentials = AccountSecrets::Caldav {
        username: request.credentials.username.trim().to_string(),
        password: request.credentials.password,
    };
    let source = state
        .add_calendar_source(&name, &url, calendar_href, credentials)
        .await?;
    tracing::info!(source = %source.id, "source CalDAV ajoutée");
    Ok((StatusCode::CREATED, Json(source)))
}

/// Agenda CalDAV d'un compte mail déjà connecté : le mot de passe du compte
/// sert d'authentification Basic, aucun identifiant ne passe par la requête.
#[derive(Deserialize)]
struct AccountSourceRequest {
    account_id: String,
    /// Serveur CalDAV du compte ; par défaut `https://<hôte IMAP>/dav/`.
    #[serde(default)]
    url: Option<String>,
    /// Collection voulue (celle d'un collègue, par exemple) ; le calendrier du
    /// compte est déduit de son adresse quand elle manque.
    #[serde(default)]
    calendar_href: Option<String>,
}

/// Credentials and base URL of the CalDAV server of a mail account: the account
/// password only ever travels to the mail server of that account.
async fn account_caldav(
    state: &AppState,
    account_id: &str,
    url: Option<String>,
) -> Result<(String, String, reqwest::Url), ApiError> {
    let account = state.account(account_id).await?;
    let password = match &account.auth {
        AuthConfig::Password { password } => password.clone(),
        AuthConfig::OAuth2 { .. } => {
            return Err(ApiError::bad_request(
                "caldav",
                "ce compte utilise OAuth ; ajoutez son agenda via Google",
            ))
        }
    };
    let username = account.username.trim();
    let username = if username.is_empty() {
        account.email.trim()
    } else {
        username
    };
    let base = match trimmed(url) {
        Some(url) => url,
        None => format!("https://{}/dav/", account.imap.host.trim()),
    };
    let base = reqwest::Url::parse(&base).map_err(|error| {
        ApiError::bad_request("caldav", format!("URL CalDAV invalide : {error}"))
    })?;
    // Le mot de passe du compte ne part que vers son propre serveur mail.
    let url_host = base.host_str().unwrap_or_default();
    if !url_host.eq_ignore_ascii_case(account.imap.host.trim()) {
        return Err(ApiError::bad_request(
            "caldav",
            "l'URL doit viser le serveur mail du compte",
        ));
    }
    let loopback = matches!(url_host, "127.0.0.1" | "::1" | "localhost");
    if base.scheme() != "https" && !(loopback && base.scheme() == "http") {
        return Err(ApiError::bad_request(
            "caldav",
            "HTTPS requis pour l'agenda du compte",
        ));
    }
    Ok((username.to_string(), password, base))
}

/// Rien n'est rangé tant que le serveur n'a pas répondu ; la source emprunte
/// ensuite les identifiants du compte, sans copie dans le coffre.
async fn add_source_from_account(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<AccountSourceRequest>,
) -> Result<(StatusCode, Json<CalendarSource>), ApiError> {
    let account_id = request.account_id.trim();
    if account_id.is_empty() {
        return Err(ApiError::bad_request("caldav", "il manque « account_id »"));
    }
    let email = state.account(account_id).await?.email;
    let (username, password, base) = account_caldav(&state, account_id, request.url).await?;
    let client = CaldavClient::new(base.as_str(), &username, &password)?;
    let calendar_href = match request.calendar_href.as_deref() {
        Some(href) => {
            let href = collection_href(&base, href)?;
            client.events(Some(href.as_str())).await?;
            tracing::debug!(account = %account_id, "collection du compte retenue");
            Some(href)
        }
        None => match client.discover().await {
            Ok(collections) => {
                tracing::debug!(
                    account = %account_id,
                    calendars = collections.len(),
                    "agenda du compte découvert"
                );
                None
            }
            Err(error @ MailError::Auth(_)) => return Err(error.into()),
            Err(error) => {
                let href = zimbra_calendar(&base, &email)?;
                tracing::debug!(
                    %error,
                    account = %account_id,
                    "découverte impossible, calendrier Zimbra essayé"
                );
                client.events(Some(href.as_str())).await?;
                Some(href.to_string())
            }
        },
    };
    let name = host(base.as_str())?;
    let source =
        state.add_account_calendar_source(&name, base.as_str(), calendar_href, account_id)?;
    tracing::info!(source = %source.id, account = %account_id, "agenda du compte lié");
    Ok((StatusCode::CREATED, Json(source)))
}

/// `<base>/<email>/Calendar`, le calendrier que Zimbra expose pour le compte.
fn zimbra_calendar(base: &reqwest::Url, email: &str) -> Result<reqwest::Url, ApiError> {
    let email = email.trim();
    if email.is_empty() {
        return Err(ApiError::bad_request(
            "caldav",
            "le compte n'a pas d'adresse pour dériver son calendrier",
        ));
    }
    let mut root = base.clone();
    if !root.path().ends_with('/') {
        let path = format!("{}/", root.path());
        root.set_path(&path);
    }
    root.join(&format!("{email}/Calendar")).map_err(|error| {
        ApiError::bad_request("caldav", format!("URL de calendrier invalide : {error}"))
    })
}

async fn remove_source(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<StatusCode, ApiError> {
    if !state.remove_calendar_source(&id).await? {
        return Err(ApiError::not_found(format!(
            "source CalDAV « {id} » inconnue"
        )));
    }
    tracing::info!(source = %id, "source CalDAV supprimée");
    Ok(StatusCode::NO_CONTENT)
}

/// Reads a stored source with its own credentials: none travels in the request.
async fn source_events(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<ExternalEvent>>, ApiError> {
    let source = state.calendar_source(&id)?;
    let (username, password) = state.calendar_credentials(&id).await?;
    let client = CaldavClient::new(&source.url, &username, &password)?;
    let events = client.events(source.calendar_href.as_deref()).await?;
    tracing::debug!(source = %id, events = events.len(), "événements CalDAV récupérés");
    Ok(Json(events))
}

/// One event written to a stored source: every field of [`ExternalEvent`]
/// (its `uid` included) plus the `etag` the server answered.
#[derive(Serialize)]
struct WrittenEvent {
    #[serde(flatten)]
    event: ExternalEvent,
    #[serde(skip_serializing_if = "Option::is_none")]
    etag: Option<String>,
}

#[derive(Deserialize)]
struct EventRequest {
    #[serde(default)]
    title: String,
    /// `YYYY-MM-DD` of the event.
    #[serde(default)]
    date: String,
    /// `HH:MM`; absent, the event lasts the whole day.
    #[serde(default)]
    start: Option<String>,
    #[serde(default)]
    end: Option<String>,
    #[serde(default)]
    location: Option<String>,
    #[serde(default)]
    description: Option<String>,
    /// ETag the caller holds: a stale one is refused by the server (412).
    #[serde(default)]
    etag: Option<String>,
    /// Guest addresses; with at least one, the write is an invitation the
    /// CalDAV server schedules itself (RFC 6638).
    #[serde(default)]
    attendees: Vec<String>,
}

impl EventRequest {
    /// The event as it is written, `uid` being the one of the resource.
    fn event(&self, uid: String) -> Result<ExternalEvent, ApiError> {
        let title = self.title.trim();
        if title.is_empty() {
            return Err(ApiError::bad_request("calendar", "il manque « title »"));
        }
        let date = self.date.trim();
        if date.is_empty() {
            return Err(ApiError::bad_request("calendar", "il manque « date »"));
        }
        let start = trimmed(self.start.clone());
        let attendees: Vec<String> = self
            .attendees
            .iter()
            .filter_map(|attendee| address_of(attendee))
            .collect();
        Ok(ExternalEvent {
            uid: Some(uid),
            title: title.to_string(),
            date: date.to_string(),
            all_day: start.is_none(),
            start,
            end: trimmed(self.end.clone()),
            timezone: None,
            location: trimmed(self.location.clone()),
            description: trimmed(self.description.clone()),
            recurring: false,
            recurrence_id: None,
            organizer: None,
            attendees: (!attendees.is_empty()).then_some(attendees),
            source: None,
        })
    }
}

#[derive(Deserialize, Default)]
struct DeleteQuery {
    #[serde(default)]
    etag: Option<String>,
}

async fn source_event_create(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<EventRequest>,
) -> Result<(StatusCode, Json<WrittenEvent>), ApiError> {
    let (source, client, collection) = source_collection(&state, &id).await?;
    let mut event = request.event(event_uid(None))?;
    event.organizer = organizer(&state, &source, &client).await;
    event.source = Some(source.name.clone());
    let etag = client.put_event(&collection, &event, None).await?;
    tracing::debug!(source = %id, uid = event.uid.as_deref().unwrap_or_default(), "événement CalDAV créé");
    Ok((StatusCode::CREATED, Json(WrittenEvent { event, etag })))
}

/// The ETag of the caller wins; without one the current ETag is read first so
/// the write stays conditional.
async fn source_event_update(
    Path((id, uid)): Path<(String, String)>,
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<EventRequest>,
) -> Result<Json<WrittenEvent>, ApiError> {
    let (source, client, collection) = source_collection(&state, &id).await?;
    let etag = match trimmed(request.etag.clone()) {
        Some(etag) => etag,
        None => client.get_etag(&collection, &uid).await?.ok_or_else(|| {
            ApiError::gateway(
                "caldav",
                format!("le serveur ne donne pas d'ETag pour « {uid} » : mise à jour conditionnelle impossible"),
            )
        })?,
    };
    let mut event = request.event(uid)?;
    event.organizer = organizer(&state, &source, &client).await;
    event.source = Some(source.name.clone());
    let etag = client.put_event(&collection, &event, Some(&etag)).await?;
    tracing::debug!(source = %id, uid = event.uid.as_deref().unwrap_or_default(), "événement CalDAV mis à jour");
    Ok(Json(WrittenEvent { event, etag }))
}

async fn source_event_delete(
    Path((id, uid)): Path<(String, String)>,
    State(state): State<Arc<AppState>>,
    Query(query): Query<DeleteQuery>,
) -> Result<StatusCode, ApiError> {
    let (_, client, collection) = source_collection(&state, &id).await?;
    client
        .delete_event(&collection, &uid, trimmed(query.etag).as_deref())
        .await?;
    tracing::debug!(source = %id, uid = %uid, "événement CalDAV supprimé");
    Ok(StatusCode::NO_CONTENT)
}

/// Address that signs the invitations of a source: the one of the mail account
/// it borrows its credentials from, else the CalDAV user when that is an address.
/// `None` for a standalone source naming a plain login: the write then carries
/// no `ORGANIZER`, and the server schedules nothing.
async fn organizer(
    state: &AppState,
    source: &CalendarSource,
    client: &CaldavClient,
) -> Option<String> {
    if let Some(account_id) = source.account_id.as_deref() {
        if let Ok(account) = state.account(account_id).await {
            return address_of(&account.email);
        }
    }
    address_of(client.username())
}

/// Source and client of a CalDAV write, credentials resolved.
pub(crate) async fn source_client(
    state: &AppState,
    id: &str,
) -> Result<(CalendarSource, CaldavClient), ApiError> {
    let source = state.calendar_source(id)?;
    let (username, password) = state.calendar_credentials(id).await?;
    let client = CaldavClient::new(&source.url, &username, &password)?;
    Ok((source, client))
}

/// Source, client and collection a write goes to.
pub(crate) async fn source_collection(
    state: &AppState,
    id: &str,
) -> Result<(CalendarSource, CaldavClient, String), ApiError> {
    let (source, client) = source_client(state, id).await?;
    let collection = match source
        .calendar_href
        .as_deref()
        .map(str::trim)
        .filter(|href| !href.is_empty())
    {
        Some(href) => href.to_string(),
        None => match client.discover().await?.as_slice() {
            [only] => only.href.clone(),
            [] => {
                return Err(ApiError::bad_request(
                    "caldav",
                    format!("la source « {id} » n'a aucun calendrier à écrire"),
                ))
            }
            _ => {
                return Err(ApiError::bad_request(
                    "caldav",
                    format!(
                        "la source « {id} » a plusieurs calendriers : précisez « calendar_href »"
                    ),
                ))
            }
        },
    };
    Ok((source, client, collection))
}

#[derive(Deserialize)]
struct ImportRequest {
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    url: Option<String>,
    /// Label copied onto every event; defaults to the fetched URL.
    #[serde(default)]
    source: Option<String>,
}

async fn import(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<ImportRequest>,
) -> Result<Json<Vec<ExternalEvent>>, ApiError> {
    let label = trimmed(request.source);
    let (content, source) = match (trimmed(request.content), trimmed(request.url)) {
        (Some(content), None) => (content, label),
        (None, Some(raw_url)) => {
            let url = calendar_url(&raw_url)?;
            let content = fetch(&url, state.calendar_fetch_allows_private()).await?;
            let source = label.or_else(|| Some(url.to_string()));
            (content, source)
        }
        (Some(_), Some(_)) => {
            return Err(ApiError::bad_request(
                "calendar",
                "fournissez « content » ou « url », pas les deux",
            ))
        }
        (None, None) => {
            return Err(ApiError::bad_request(
                "calendar",
                "il manque « content » ou « url »",
            ))
        }
    };
    let events = parse_events(&content, source.as_deref())?;
    tracing::debug!(events = events.len(), "calendrier iCalendar importé");
    Ok(Json(events))
}

fn trimmed(value: Option<String>) -> Option<String> {
    value
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// Default label of a source: the server it points at.
fn host(url: &str) -> Result<String, ApiError> {
    reqwest::Url::parse(url)
        .ok()
        .and_then(|url| url.host_str().map(str::to_string))
        .ok_or_else(|| ApiError::bad_request("caldav", format!("URL sans hôte : « {url} »")))
}

fn calendar_url(raw: &str) -> Result<reqwest::Url, ApiError> {
    let url = reqwest::Url::parse(raw).map_err(|error| {
        ApiError::bad_request("calendar", format!("URL de calendrier invalide : {error}"))
    })?;
    match url.scheme() {
        "http" | "https" => Ok(url),
        scheme => Err(ApiError::bad_request(
            "calendar",
            format!("schéma d'URL refusé : « {scheme} » (http ou https)"),
        )),
    }
}

/// Reads at most [`MAX_ICS_BYTES`] of the calendar, then refuses the rest: the
/// size announced and the size actually received are both checked. Redirects
/// are followed by hand so each destination is checked against private and
/// loopback networks.
async fn fetch(url: &reqwest::Url, allow_private: bool) -> Result<String, ApiError> {
    let mut current = url.clone();
    for _ in 0..=MAX_REDIRECTS {
        let client = fetch_client(&current, allow_private).await?;
        let response = client.get(current.clone()).send().await.map_err(|error| {
            ApiError::gateway("calendar", format!("téléchargement impossible : {error}"))
        })?;
        let status = response.status();
        if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
            let location = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| ApiError::gateway("calendar", "redirection sans destination"))?;
            let next = current.join(location).map_err(|error| {
                ApiError::gateway("calendar", format!("redirection invalide : {error}"))
            })?;
            if !matches!(next.scheme(), "http" | "https") {
                return Err(ApiError::bad_request(
                    "calendar",
                    format!(
                        "schéma d'URL refusé : « {} » (http ou https)",
                        next.scheme()
                    ),
                ));
            }
            current = next;
            continue;
        }
        if !status.is_success() {
            return Err(ApiError::gateway(
                "calendar",
                format!("le serveur de calendrier répond {status}"),
            ));
        }
        if let Some(announced) = response.content_length() {
            if announced > MAX_ICS_BYTES as u64 {
                return Err(too_large());
            }
        }
        let mut buffer = Vec::new();
        let mut response = response;
        while let Some(chunk) = response.chunk().await.map_err(|error| {
            ApiError::gateway("calendar", format!("téléchargement interrompu : {error}"))
        })? {
            if buffer.len() + chunk.len() > MAX_ICS_BYTES {
                return Err(too_large());
            }
            buffer.extend_from_slice(&chunk);
        }
        return String::from_utf8(buffer).map_err(|_| {
            ApiError::bad_request("calendar", "le calendrier téléchargé n'est pas de l'UTF-8")
        });
    }
    Err(ApiError::gateway(
        "calendar",
        format!("trop de redirections (maximum {MAX_REDIRECTS})"),
    ))
}

/// Client HTTP tied to the vetted addresses of `url`: the name cannot resolve
/// again to a private or loopback address between the check and the connect.
async fn fetch_client(
    url: &reqwest::Url,
    allow_private: bool,
) -> Result<reqwest::Client, ApiError> {
    let host = url
        .host_str()
        .filter(|host| !host.is_empty())
        .ok_or_else(|| ApiError::bad_request("calendar", format!("URL sans hôte : « {url} »")))?;
    let lookup = host.trim_start_matches('[').trim_end_matches(']');
    let port = url
        .port_or_known_default()
        .ok_or_else(|| ApiError::bad_request("calendar", format!("URL sans port : « {url} »")))?;
    let addrs: Vec<SocketAddr> = tokio::net::lookup_host((lookup, port))
        .await
        .map_err(|error| {
            ApiError::gateway(
                "calendar",
                format!("résolution de « {host} » impossible : {error}"),
            )
        })?
        .collect();
    if addrs.is_empty() {
        return Err(ApiError::gateway(
            "calendar",
            format!("« {host} » ne résout vers aucune adresse"),
        ));
    }
    if !allow_private && addrs.iter().any(|addr| !is_public_ip(addr.ip())) {
        return Err(ApiError::bad_request(
            "calendar",
            format!("adresse locale ou privée refusée pour « {host} »"),
        ));
    }
    reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(FETCH_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .resolve_to_addrs(host, &addrs)
        .user_agent(concat!("Lavande/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|error| ApiError::internal("calendar", format!("client HTTP : {error}")))
}

pub(crate) fn is_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_public_v4(v4),
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_public_v4(v4),
            None => is_public_v6(v6),
        },
    }
}

fn is_public_v4(v4: Ipv4Addr) -> bool {
    let [a, b, ..] = v4.octets();
    !(a == 0
        || v4.is_private()
        || v4.is_loopback()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_unspecified()
        || v4.is_multicast()
        || (a == 100 && (64..=127).contains(&b)))
}

fn is_public_v6(v6: Ipv6Addr) -> bool {
    let segments = v6.segments();
    let is_ula = (segments[0] & 0xfe00) == 0xfc00;
    let is_link_local = (segments[0] & 0xffc0) == 0xfe80;
    !(v6.is_loopback() || v6.is_unspecified() || v6.is_multicast() || is_ula || is_link_local)
}

fn too_large() -> ApiError {
    ApiError::new(
        StatusCode::PAYLOAD_TOO_LARGE,
        "calendar",
        format!("calendrier trop volumineux (maximum {MAX_ICS_BYTES} octets)"),
    )
}

/// `href` of a collection on the server of `base`: an absolute URL is kept as
/// given, a relative one resolved against the base. A collection of another
/// host would carry the credentials of this one.
fn collection_href(base: &reqwest::Url, href: &str) -> Result<String, ApiError> {
    let href = href.trim();
    if href.is_empty() {
        return Err(ApiError::bad_request(
            "caldav",
            "il manque le chemin du calendrier",
        ));
    }
    let target = base.join(href).map_err(|error| {
        ApiError::bad_request("caldav", format!("chemin de calendrier invalide : {error}"))
    })?;
    if !target
        .host_str()
        .unwrap_or_default()
        .eq_ignore_ascii_case(base.host_str().unwrap_or_default())
    {
        return Err(ApiError::bad_request(
            "caldav",
            "le calendrier doit être sur le même serveur que l'agenda",
        ));
    }
    if target.path().trim_matches('/').is_empty() {
        return Err(ApiError::bad_request(
            "caldav",
            "le chemin du calendrier est vide",
        ));
    }
    Ok(target.to_string())
}

/// Collections a CalDAV account holds, probed with the credentials of the
/// request: nothing is stored here.
async fn caldav_collections(
    ApiJson(request): ApiJson<CaldavRequest>,
) -> Result<Json<Vec<CalendarCollection>>, ApiError> {
    let collections = request.client()?.discover().await?;
    tracing::debug!(
        collections = collections.len(),
        "collections CalDAV listées"
    );
    Ok(Json(collections))
}

/// Collections of a stored source, read with its own credentials.
async fn source_collections(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<CalendarCollection>>, ApiError> {
    let source = state.calendar_source(&id)?;
    let (username, password) = state.calendar_credentials(&id).await?;
    let client = CaldavClient::new(&source.url, &username, &password)?;
    let collections = client.discover().await?;
    tracing::debug!(source = %id, collections = collections.len(), "collections CalDAV listées");
    Ok(Json(collections))
}

/// Server of the account when it is not `https://<hôte IMAP>/dav/`; the host
/// check of [`account_caldav`] still applies.
#[derive(Deserialize)]
struct CollectionsQuery {
    #[serde(default)]
    url: Option<String>,
}

/// Collections of the CalDAV server of a mail account: the password stays in
/// the vault, only its use travels.
async fn account_collections(
    Path(account_id): Path<String>,
    Query(query): Query<CollectionsQuery>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<Vec<CalendarCollection>>, ApiError> {
    let (username, password, base) = account_caldav(&state, &account_id, query.url).await?;
    let client = CaldavClient::new(base.as_str(), &username, &password)?;
    let collections = client.discover().await?;
    tracing::debug!(
        account = %account_id,
        collections = collections.len(),
        "collections CalDAV du compte listées"
    );
    Ok(Json(collections))
}

#[derive(Deserialize)]
struct SourceUpdate {
    /// Collection to read from now on; absent or null reads every discovered
    /// calendar.
    #[serde(default)]
    calendar_href: Option<String>,
}

/// Narrows a stored source to another collection of its server. The collection
/// is read once before it is written: a source never points at nothing.
async fn update_source(
    Path(id): Path<String>,
    State(state): State<Arc<AppState>>,
    ApiJson(change): ApiJson<SourceUpdate>,
) -> Result<Json<CalendarSource>, ApiError> {
    let source = state.calendar_source(&id)?;
    let base = reqwest::Url::parse(source.url.trim()).map_err(|error| {
        ApiError::bad_request("caldav", format!("URL de la source illisible : {error}"))
    })?;
    let href = match change.calendar_href.as_deref() {
        Some(href) => Some(collection_href(&base, href)?),
        None => None,
    };
    if let Some(href) = href.as_deref() {
        let (username, password) = state.calendar_credentials(&id).await?;
        let client = CaldavClient::new(&source.url, &username, &password)?;
        let events = client.events(Some(href)).await?;
        tracing::debug!(source = %id, events = events.len(), "collection de la source lue");
    }
    let updated = state.set_calendar_href(&id, href)?;
    tracing::info!(source = %id, "collection de la source CalDAV changée");
    Ok(Json(updated))
}
