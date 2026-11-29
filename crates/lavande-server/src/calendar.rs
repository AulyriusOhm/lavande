//! `/api/calendar` : le cache serveur des agendas externes (plan §6, §7,
//! Phase 3).
//!
//! Le serveur relit CalDAV et Google Calendar toutes les quinze minutes et garde
//! le dernier état connu dans `server.db` : le widget Android et le Webmail
//! lisent alors l'agenda sans réseau vers le fournisseur, jamais en IMAP (§8).
//! Une source en échec n'écrase pas sa ligne — le client lit du cache daté plutôt
//! qu'un agenda vide, qui lui ferait croire à une journée libre.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::State;
use axum::routing::{get, post};
use axum::{Json, Router};
use chrono::{Local, NaiveDate, NaiveTime, TimeZone, Utc};
use serde_json::{json, Value};

use lavande_mail::caldav::CaldavClient;
use lavande_mail::config::{AccountConfig, AuthConfig};
use lavande_mail::gcal::GcalClient;
use lavande_mail::ics::ExternalEvent;
use lavande_mail::oauth::GOOGLE_TOKEN_ENDPOINT;
use lavande_mail_api::calendar_sources::CalendarSource;
use lavande_mail_api::error::ApiError;
use lavande_mail_api::events::Event;
use lavande_mail_api::widget_agenda::WidgetEvent;

use crate::db::{now_seconds, store_error};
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

pub fn router() -> Router<Arc<ServerState>> {
    Router::new()
        .route("/api/calendar/events", get(events))
        .route("/api/calendar/refresh", post(refresh))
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

/// Relit toutes les sources : CalDAV de `calendars.json`, puis les calendriers
/// des comptes Google. Une source qui échoue est journalisée et laissée telle
/// quelle, les autres rafraîchissent quand même.
async fn refresh_all(state: &Arc<ServerState>) -> RefreshReport {
    // Sans l'état précédent, chaque source sera vue comme modifiée : le cache est
    // quand même relu (c'est ce qui compte), et l'événement SSE annonce un
    // changement qui a bien eu lieu.
    let mut known: HashMap<String, String> = match state.db.agenda_cache() {
        Ok(rows) => rows
            .into_iter()
            .map(|row| (row.source_id, row.events))
            .collect(),
        Err(error) => {
            tracing::warn!(%error, "cache d'agenda illisible, comparaison impossible");
            HashMap::new()
        }
    };
    let mut report = RefreshReport {
        refreshed: 0,
        changed: false,
    };
    match state.mail.calendar_sources() {
        Ok(sources) => {
            for source in &sources {
                refresh_caldav_source(state, source, &mut known, &mut report).await;
            }
        }
        Err(error) => tracing::warn!(
            error = error.message(),
            "sources CalDAV illisibles, cache d'agenda partiel"
        ),
    }
    match state.mail.accounts().await {
        Ok(accounts) => {
            for account in accounts.iter().filter(|account| google_account(account)) {
                refresh_google_account(state, account, &mut known, &mut report).await;
            }
        }
        Err(error) => tracing::warn!(
            error = error.message(),
            "comptes illisibles, calendriers Google non rafraîchis"
        ),
    }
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
/// source du cache, relue sur la fenêtre `now-30j … now+60j`.
async fn refresh_google_account(
    state: &Arc<ServerState>,
    account: &AccountConfig,
    known: &mut HashMap<String, String>,
    report: &mut RefreshReport,
) {
    let mut client = match GcalClient::new(account) {
        Ok(client) => client,
        Err(error) => {
            tracing::warn!(account = %account.id, %error, "client Google Calendar impossible");
            return;
        }
    };
    let calendars = match client.calendars().await {
        Ok(calendars) => calendars,
        Err(error) => {
            tracing::warn!(account = %account.id, %error, "calendriers Google illisibles");
            return;
        }
    };
    let now = Utc::now();
    let time_min = (now - chrono::Duration::days(WINDOW_BEFORE_DAYS))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let time_max = (now + chrono::Duration::days(WINDOW_AFTER_DAYS))
        .to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    for calendar in &calendars {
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
        store_source(
            state,
            &format!("{GOOGLE_SOURCE_PREFIX}:{}:{}", account.id, calendar.id),
            &name,
            "google",
            &events,
            known,
            report,
        );
    }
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
                        end + 86_400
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
            (start, start + 86_400)
        }
    };
    let id = match event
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
}
