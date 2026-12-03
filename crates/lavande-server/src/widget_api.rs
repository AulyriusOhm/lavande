//! `/api/widget/summary` : le résumé que lit le widget Android d'écran
//! d'accueil (plan §7, §8, Phase 3).
//!
//! Lecture seule et sans réseau : store SQLite déjà synchronisé plus le cache
//! d'agenda local, jamais d'IMAP ni d'appel au fournisseur. C'est le contrat du
//! réveil push — l'appareil ouvre cette route dans la seconde qui suit le ping
//! et affiche un résumé, ce qui suppose une réponse bien en dessous des deux
//! secondes annoncées au plan §8.

use std::sync::Arc;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use chrono::{Local, Utc};
use serde_json::{json, Value};

use lavande_mail::ics::ExternalEvent;
use lavande_mail::store::Store;
use lavande_mail_api::decision::{self, DecisionConfig};
use lavande_mail_api::error::ApiError;
use lavande_mail_api::widget::{self, WidgetMail};
use lavande_mail_api::widget_agenda::{self, WidgetAgendaSummary, WidgetEvent};

use crate::calendar::{today_bounds, widget_event};
use crate::db::{store_error, AgendaCacheRow};
use crate::state::ServerState;

/// Le widget d'écran d'accueil affiche une poignée de mails : même limite que le
/// pont de synchronisation Android (`src-tauri/src/sync_bridge.rs`), pour que le
/// résumé serveur et le résumé local montrent la même chose.
const MAIL_LIMIT: usize = 10;

pub fn router() -> Router<Arc<ServerState>> {
    Router::new().route("/api/widget/summary", get(summary))
}

async fn summary(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let accounts = state.mail.accounts().await?;
    let labels: Vec<(String, String)> = accounts
        .iter()
        .map(|account| (account.id.clone(), account.label.clone()))
        .collect();
    let mut mail = widget::summarize(state.mail.store(), &labels, MAIL_LIMIT, None)
        .map_err(|error| ApiError::internal("store", format!("résumé du widget : {error}")))?;
    let config = decision_config(&state);
    for entry in &mut mail.mails {
        entry.should_notify = should_notify(state.mail.store(), &config, entry);
    }
    let agenda = agenda_summary(&state)?;
    Ok(Json(json!({ "mail": mail, "agenda": agenda })))
}

/// La configuration du triage, ou ses défauts quand `decision.json` est absent ou
/// illisible : le widget ne doit pas échouer parce qu'aucun triage n'est réglé.
fn decision_config(state: &ServerState) -> DecisionConfig {
    match state.mail.decision_config() {
        Ok(config) => config,
        Err(error) => {
            tracing::warn!(
                error = error.message(),
                "decision.json illisible, réglages de notification par défaut"
            );
            DecisionConfig::default()
        }
    }
}

/// `should_notify` d'un mail, calculé comme le publie la veille IDLE
/// (`events::new_mail_notices_with_config`) : la décision du store, le spam
/// neutralisé si le réglage le demande, puis le filtre de notification. Le widget
/// répond donc la même chose que le flux SSE pour le même mail, et `None` quand
/// aucun triage ne l'a encore examiné. La décision se retrouve par `Message-ID` :
/// le résumé ne porte que des fils, il n'a plus le dossier ni l'uid du message.
fn should_notify(store: &Store, config: &DecisionConfig, mail: &WidgetMail) -> Option<bool> {
    // Un mail déjà lu ne notifie jamais, cohérent avec `widget::summarize`.
    if !mail.unread {
        return Some(false);
    }
    let message_id = mail.message_id.as_deref()?;
    if let Ok(Some((account, folder, uid))) = store.find_message_by_message_id(message_id) {
        if let Ok(Some(message)) = store.get_message(&account, &folder, uid) {
            if lavande_mail_api::rspamd::is_spam(message.spam_score, config.rspamd_threshold) {
                return Some(false);
            }
        }
    }
    let mut decision = store
        .get_decision_by_message_id(message_id)
        .ok()
        .flatten()?;
    decision::neutralize_spam(config, &mut decision);
    Some(decision::should_notify(config, &decision))
}

/// Agenda du widget : les événements du cache, réduits à la journée courante, au
/// prochain rendez-vous et à l'état « journée libre ». Le jour courant est celui
/// du fuseau local de l'hôte, celui dans lequel l'utilisateur lit son agenda.
fn agenda_summary(state: &ServerState) -> Result<WidgetAgendaSummary, ApiError> {
    let rows = state.db.agenda_cache().map_err(store_error)?;
    let events = cached_events(&rows)?;
    let now = Utc::now().timestamp();
    let (day_start, day_end) = today_bounds(Local::now().date_naive());
    Ok(widget_agenda::summarize_agenda(
        &events, now, day_start, day_end,
    ))
}

/// Événements du cache convertis pour le widget. Le nom de la source devient le
/// libellé du calendrier : c'est ce que le widget affiche sous le rendez-vous.
fn cached_events(rows: &[AgendaCacheRow]) -> Result<Vec<WidgetEvent>, ApiError> {
    let mut events = Vec::new();
    for row in rows {
        let cached: Vec<ExternalEvent> = serde_json::from_str(&row.events).map_err(|error| {
            ApiError::internal(
                "store",
                format!(
                    "cache d'agenda illisible pour « {} » : {error}",
                    row.source_id
                ),
            )
        })?;
        for event in &cached {
            if let Some(event) = widget_event(&row.name, event) {
                events.push(event);
            }
        }
    }
    Ok(events)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(name: &str, events: Value) -> AgendaCacheRow {
        AgendaCacheRow {
            source_id: name.to_lowercase(),
            name: name.to_string(),
            kind: "caldav".to_string(),
            events: events.to_string(),
            refreshed_at: 1_000,
        }
    }

    /// Un seul cache, deux sources : les événements arrivent avec le libellé de
    /// leur calendrier, sinon le widget ne saurait pas d'où ils viennent.
    #[test]
    fn les_evenements_du_cache_portent_le_nom_de_leur_source() {
        let rows = vec![
            row(
                "Perso",
                json!([{
                    "uid": "a",
                    "title": "Déjeuner",
                    "date": "2026-12-01",
                    "start": "12:00",
                    "end": "13:00",
                    "all_day": false,
                    "timezone": "UTC",
                    "location": null,
                    "description": null,
                    "recurring": false,
                    "source": null,
                }]),
            ),
            row(
                "Travail",
                json!([{
                    "uid": "b",
                    "title": "Point équipe",
                    "date": "2026-12-02",
                    "start": null,
                    "end": null,
                    "all_day": true,
                    "timezone": null,
                    "location": "Bureau",
                    "description": null,
                    "recurring": false,
                    "source": null,
                }]),
            ),
        ];
        let events = cached_events(&rows).expect("conversion");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].calendar, "Perso");
        assert_eq!(events[0].id, "Perso:a");
        assert_eq!(events[1].calendar, "Travail");
        assert_eq!(events[1].location.as_deref(), Some("Bureau"));
        assert_eq!(events[1].end - events[1].start, 86_400);
    }

    #[test]
    fn un_cache_vide_donne_un_agenda_vide() {
        assert!(cached_events(&[]).expect("conversion").is_empty());
    }

    /// Un cache corrompu est une panne serveur, pas un agenda vide : rendre une
    /// journée libre ferait croire à une absence de rendez-vous.
    #[test]
    fn un_cache_illisible_est_une_erreur() {
        let rows = vec![row("Perso", json!("pas un tableau"))];
        let error = cached_events(&rows).expect_err("refus");
        assert_eq!(error.kind(), "store");
    }

    /// Un mail déjà lu ne notifie jamais, même si sa décision Système 1 le
    /// recommande : cohérence stricte avec `widget::summarize`.
    #[test]
    fn un_mail_lu_ne_notifie_jamais_dans_le_widget_serveur() {
        let store = Store::open_in_memory().expect("store");
        store.migrate().expect("migration");
        let config = DecisionConfig::default();
        let read_mail = WidgetMail {
            id: "perso:INBOX:1".to_string(),
            account: "perso".to_string(),
            label: "Perso".to_string(),
            subject: "Urgent".to_string(),
            from: "Marc".to_string(),
            date: Some(1_731_000_000),
            unread: false,
            message_id: Some("<m1@x>".to_string()),
            category: None,
            urgency: None,
            totp_code: None,
            totp_service: None,
            should_notify: None,
        };
        assert_eq!(should_notify(&store, &config, &read_mail), Some(false));
    }
}
