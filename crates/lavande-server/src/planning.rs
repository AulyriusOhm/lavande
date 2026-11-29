//! `/api/planning` : tâches, suggestions et rendez-vous de la planification,
//! centralisés pour que le PC, le Webmail et Android lisent la même liste
//! (plan §7, Phase 3 puis 5).
//!
//! Le contenu d'une tâche, d'une suggestion ou d'un rendez-vous est le JSON du
//! client, stocké tel quel : l'interface l'écrit et le relit, et le serveur ne
//! valide que ce dont il a besoin pour trier, dédupliquer et promouvoir (`id`,
//! `state`, `status`). Une
//! colonne par champ imposerait une migration de `server.db` à chaque réglage
//! ajouté côté front, pour un serveur qui ne lit jamais ces champs.
//!
//! La déduplication des suggestions est le miroir exact de
//! `src/lib/sync/merge.ts` : deux propositions identiques extraites du même mail
//! doivent produire le même identifiant des deux côtés, sinon un client verrait
//! deux fois la même suggestion après un aller-retour par le serveur.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::routing::{get, post, put};
use axum::{Json, Router};
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use lavande_mail_api::error::ApiError;
use lavande_mail_api::events::Event;

use crate::ai::types::CalendarEvent;
use crate::db::{now_millis, now_seconds, store_error, ServerDb};
use crate::state::ServerState;

/// États d'une tâche, ceux de l'interface (`todo` → `done`). Une valeur inconnue
/// est refusée : elle viendrait d'une version du front que ce serveur ne connaît
/// pas, et la colonne `state` de `server.db` ne doit contenir que ce vocabulaire.
const TASK_STATES: [&str; 5] = ["todo", "doing", "waiting", "review", "done"];

/// Préfixes d'identifiants, ceux du client : une suggestion extraite d'un mail,
/// et la tâche qu'elle devient une fois acceptée.
const SUGGESTION_PREFIX: &str = "sg:";
const TASK_PREFIX: &str = "ts:";

/// 22 caractères de base64url = 132 bits du condensat : assez pour qu'une
/// collision entre deux propositions reste théorique, assez court pour tenir
/// dans une URL de route.
const ID_DIGEST_LENGTH: usize = 22;

const PUNCTUATION_TAIL: [char; 7] = ['.', '!', '?', '…', ':', ';', ','];

pub fn router() -> Router<Arc<ServerState>> {
    Router::new()
        .route("/api/planning/tasks", get(tasks))
        .route(
            "/api/planning/tasks/{id}",
            put(put_task).delete(delete_task),
        )
        .route("/api/planning/suggestions", get(suggestions).post(propose))
        .route("/api/planning/suggestions/{id}/accept", post(accept))
        .route("/api/planning/suggestions/{id}/dismiss", post(dismiss))
        .route("/api/planning/suggestions/{id}/unpromote", post(unpromote))
        .route("/api/planning/events", get(events))
        .route(
            "/api/planning/events/{id}",
            put(put_event).delete(delete_event),
        )
}

/// Les tâches telles qu'elles ont été écrites, la plus récemment modifiée
/// d'abord.
async fn tasks(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let rows = state.db.planning_tasks().map_err(store_error)?;
    let tasks = rows
        .iter()
        .map(|row| stored_value(&row.payload))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({ "tasks": tasks })))
}

/// Écrit une tâche. L'identifiant du corps et celui du chemin doivent coïncider :
/// un client qui se trompe écraserait sinon la tâche d'un autre identifiant.
async fn put_task(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let checked = checked_task(&body)?;
    if checked.id != id {
        return Err(ApiError::bad_request(
            "config",
            format!(
                "identifiant de tâche différent du chemin : « {} » dans le corps, « {id} » dans l'URL",
                checked.id
            ),
        ));
    }
    state
        .db
        .upsert_planning_task(&checked.id, &checked.payload, &checked.state, now_seconds())
        .map_err(store_error)?;
    publish(&state);
    Ok(Json(json!({ "task": body })))
}

async fn delete_task(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    match state.db.delete_planning_task(&id).map_err(store_error)? {
        true => {
            publish(&state);
            Ok(StatusCode::NO_CONTENT)
        }
        false => Err(unknown_task(&id)),
    }
}

/// Les suggestions, chacune avec son statut et la tâche qu'elle a produite : le
/// client n'a pas à recouper deux listes pour savoir ce qui reste à décider.
async fn suggestions(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let rows = state.db.planning_suggestions().map_err(store_error)?;
    let mut suggestions = Vec::with_capacity(rows.len());
    for row in &rows {
        let mut suggestion = stored_value(&row.payload)?;
        if let Some(object) = suggestion.as_object_mut() {
            object.insert("status".to_string(), Value::String(row.status.clone()));
            if let Some(task_id) = row.task_id.as_deref() {
                object.insert("task_id".to_string(), Value::String(task_id.to_string()));
            }
        }
        suggestions.push(suggestion);
    }
    Ok(Json(json!({ "suggestions": suggestions })))
}

#[derive(Deserialize)]
struct ProposeBody {
    suggestion: Option<Value>,
    /// Le client repose une suggestion déjà connue (le mail a été relu) : sa
    /// date est remise à l'heure pour qu'elle remonte en tête de liste.
    #[serde(default)]
    restamp: bool,
}

/// Les rendez-vous tels qu'ils ont été écrits, le plus récemment modifié
/// d'abord. L'agenda se trie par jour et par heure côté client : lui seul sait
/// dans quel ordre il affiche ses journées.
async fn events(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let rows = state.db.planning_events().map_err(store_error)?;
    let events = rows
        .iter()
        .map(|row| stored_value(&row.payload))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({ "events": events })))
}

/// Écrit un rendez-vous. L'identifiant du corps et celui du chemin doivent
/// coïncider, comme pour une tâche : un client qui se trompe écraserait sinon le
/// rendez-vous d'un autre identifiant.
async fn put_event(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let checked = checked_event(&body)?;
    if checked != id {
        return Err(ApiError::bad_request(
            "config",
            format!(
                "identifiant de rendez-vous différent du chemin : « {checked} » dans le corps, « {id} » dans l'URL"
            ),
        ));
    }
    state
        .db
        .upsert_planning_event(&id, &body.to_string(), now_seconds())
        .map_err(store_error)?;
    publish(&state);
    Ok(Json(json!({ "event": body })))
}

async fn delete_event(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    match state.db.delete_planning_event(&id).map_err(store_error)? {
        true => {
            publish(&state);
            Ok(StatusCode::NO_CONTENT)
        }
        false => Err(unknown_event(&id)),
    }
}

/// Propose une suggestion. Le serveur ne la crée qu'une fois par identifiant de
/// déduplication : un mail relu dix fois ne produit pas dix suggestions.
async fn propose(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<ProposeBody>,
) -> Result<Json<Value>, ApiError> {
    let mut suggestion = body
        .suggestion
        .ok_or_else(|| ApiError::bad_request("config", "il manque « suggestion »"))?;
    if !suggestion.is_object() {
        return Err(ApiError::bad_request(
            "config",
            "« suggestion » doit être un objet JSON",
        ));
    }
    let id = suggestion_id(&suggestion)?;
    // L'identifiant calculé entre dans le JSON stocké : le client le retrouvera
    // tel quel au prochain `GET`, sans avoir à le recalculer.
    suggestion["id"] = Value::String(id.clone());
    let timestamp = suggestion.get("timestamp").and_then(Value::as_i64);
    let now = now_seconds();
    let existing = state.db.planning_suggestion(&id).map_err(store_error)?;
    match existing {
        None => {
            state
                .db
                .insert_planning_suggestion(
                    &id,
                    &suggestion.to_string(),
                    None,
                    Some(timestamp.unwrap_or_else(now_millis)),
                    now,
                )
                .map_err(store_error)?;
            publish(&state);
            Ok(Json(json!({ "created": true, "id": id })))
        }
        Some(row) => {
            if body.restamp && row.status == "pending" {
                let restamped_at = now_millis();
                let mut stored = stored_value(&row.payload)?;
                stored["timestamp"] = json!(restamped_at);
                state
                    .db
                    .restamp_planning_suggestion(&id, &stored.to_string(), restamped_at, now)
                    .map_err(store_error)?;
                publish(&state);
            }
            Ok(Json(json!({ "created": false, "id": id })))
        }
    }
}

/// Insère une suggestion produite ailleurs qu'une route — les workers IA de fond
/// — une seule fois par identifiant de déduplication : un mail relu dix fois ne
/// produit pas dix suggestions. L'identifiant `sg:` est calculé ici, comme pour la
/// route, et recopié dans le JSON stocké. Rend `true` quand la ligne est nouvelle.
pub(crate) fn insert_suggestion(db: &ServerDb, suggestion: &mut Value) -> Result<bool, ApiError> {
    let id = suggestion_id(suggestion)?;
    suggestion["id"] = Value::String(id.clone());
    if db.planning_suggestion(&id).map_err(store_error)?.is_some() {
        return Ok(false);
    }
    let timestamp = suggestion
        .get("timestamp")
        .and_then(Value::as_i64)
        .unwrap_or_else(now_millis);
    db.insert_planning_suggestion(
        &id,
        &suggestion.to_string(),
        None,
        Some(timestamp),
        now_seconds(),
    )
    .map_err(store_error)?;
    Ok(true)
}

#[derive(Deserialize)]
struct AcceptBody {
    task: Option<Value>,
}

/// Accepte une suggestion en écrivant sa tâche : les deux dans la même
/// transaction, sinon une panne laisserait une suggestion acceptée sans tâche.
async fn accept(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
    Json(body): Json<AcceptBody>,
) -> Result<Json<Value>, ApiError> {
    let task = body
        .task
        .ok_or_else(|| ApiError::bad_request("config", "il manque « task »"))?;
    let checked = checked_task(&task)?;
    let accepted = state
        .db
        .accept_suggestion(
            &id,
            &checked.id,
            &checked.payload,
            &checked.state,
            now_seconds(),
        )
        .map_err(store_error)?;
    if !accepted {
        return Err(unknown_suggestion(&id));
    }
    publish(&state);
    Ok(Json(json!({ "task": task })))
}

async fn dismiss(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let dismissed = state
        .db
        .set_suggestion_status(&id, "dismissed", None, now_seconds())
        .map_err(store_error)?;
    if !dismissed {
        return Err(unknown_suggestion(&id));
    }
    publish(&state);
    Ok(StatusCode::NO_CONTENT)
}

/// Défait une promotion : la tâche créée par l'acceptation disparaît et la
/// suggestion redevient une décision à prendre. L'identifiant de la tâche se
/// déduit de celui de la suggestion (`ts:` + la partie après `sg:`), comme côté
/// client, donc rien ne dépend de ce que le client avait envoyé.
async fn unpromote(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
) -> Result<StatusCode, ApiError> {
    let promoted = state
        .db
        .unpromote_suggestion(&id, &promoted_task_id(&id), now_seconds())
        .map_err(store_error)?;
    if !promoted {
        return Err(unknown_suggestion(&id));
    }
    publish(&state);
    Ok(StatusCode::NO_CONTENT)
}

/// Tâche validée, prête à être stockée : l'identifiant et l'état sortis pour les
/// colonnes, le JSON entier pour `payload`.
#[derive(Debug)]
struct CheckedTask {
    id: String,
    state: String,
    payload: String,
}

fn checked_task(body: &Value) -> Result<CheckedTask, ApiError> {
    let object = body
        .as_object()
        .ok_or_else(|| ApiError::bad_request("config", "une tâche est un objet JSON"))?;
    let id = object
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| ApiError::bad_request("config", "il manque « id » dans la tâche"))?;
    let state = object
        .get("state")
        .and_then(Value::as_str)
        .filter(|state| TASK_STATES.contains(state))
        .ok_or_else(|| {
            ApiError::bad_request(
                "config",
                format!("état de tâche inconnu : attendu {}", TASK_STATES.join(", ")),
            )
        })?;
    Ok(CheckedTask {
        id: id.to_string(),
        state: state.to_string(),
        payload: body.to_string(),
    })
}

/// Identifiant d'un rendez-vous validé, prêt à être stocké.
///
/// Le corps passe par le miroir `CalendarEvent` de `ai::types` : jour, heures et
/// intitulé sont exigés avant d'atteindre `server.db`, et un rendez-vous écrit
/// par une version du front qui ne les enverrait pas est refusé ici plutôt que
/// de casser l'agenda à la relecture. Le JSON stocké reste celui du client,
/// sans passage par la structure : les champs que le serveur ne connaît pas (la
/// liaison CalDAV, par exemple) survivent au `PUT`.
fn checked_event(body: &Value) -> Result<String, ApiError> {
    let event: CalendarEvent = serde_json::from_value(body.clone()).map_err(|error| {
        ApiError::bad_request(
            "config",
            format!(
                "rendez-vous incomplet (identifiant, jour, heures et intitulé requis) : {error}"
            ),
        )
    })?;
    if event.id.trim().is_empty() {
        return Err(ApiError::bad_request(
            "config",
            "il manque « id » dans le rendez-vous",
        ));
    }
    Ok(event.id)
}

/// Identifiant de déduplication d'une suggestion. Celui que le client a déjà
/// calculé (`sg:…`) est repris tel quel ; sinon il est recalculé ici, à
/// l'identique de `suggestionId` de `src/lib/sync/merge.ts`.
fn suggestion_id(suggestion: &Value) -> Result<String, ApiError> {
    if let Some(id) = suggestion
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| id.starts_with(SUGGESTION_PREFIX))
    {
        return Ok(id.to_string());
    }
    let mail_id = suggestion
        .get("mailId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|mail_id| !mail_id.is_empty())
        .ok_or_else(|| {
            ApiError::bad_request(
                "config",
                "il manque « mailId » : sans lui, une suggestion ne peut pas être dédupliquée",
            )
        })?;
    let proposal = suggestion
        .get("proposal")
        .and_then(Value::as_str)
        .ok_or_else(|| ApiError::bad_request("config", "il manque « proposal »"))?;
    let account = suggestion
        .get("account")
        .and_then(Value::as_str)
        .unwrap_or_default();
    // Un rendez-vous se distingue d'une tâche du même mail par son créneau : deux
    // réunions le même jour donnent deux suggestions, pas une.
    let mut mail_key = format!("{account}:{mail_id}");
    if suggestion.get("kind").and_then(Value::as_str) == Some("event") {
        for field in ["date", "start"] {
            let value = suggestion
                .get(field)
                .and_then(Value::as_str)
                .unwrap_or_default();
            mail_key.push(':');
            mail_key.push_str(value);
        }
    }
    let mut hasher = Sha256::new();
    hasher.update(format!("{mail_key}|{}", normalize_proposal(proposal)).as_bytes());
    let digest = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(hasher.finalize());
    Ok(format!(
        "{SUGGESTION_PREFIX}{}",
        &digest[..ID_DIGEST_LENGTH.min(digest.len())]
    ))
}

/// Miroir de `normalizeProposal` (front) : mêmes espaces, même casse, même
/// ponctuation finale retirée. Deux propositions qui ne diffèrent que par la
/// forme doivent produire le même identifiant des deux côtés.
fn normalize_proposal(proposal: &str) -> String {
    let collapsed = proposal
        .trim()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    collapsed
        .trim_end_matches(|character: char| PUNCTUATION_TAIL.contains(&character))
        .trim()
        .to_string()
}

/// Identifiant de la tâche qu'une suggestion produit une fois acceptée.
fn promoted_task_id(suggestion_id: &str) -> String {
    let bare = suggestion_id
        .strip_prefix(SUGGESTION_PREFIX)
        .unwrap_or(suggestion_id);
    format!("{TASK_PREFIX}{bare}")
}

fn stored_value(payload: &str) -> Result<Value, ApiError> {
    serde_json::from_str(payload)
        .map_err(|error| ApiError::internal("store", format!("JSON stocké illisible : {error}")))
}

fn unknown_task(id: &str) -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "config",
        format!("tâche inconnue : {id}"),
    )
}

fn unknown_suggestion(id: &str) -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "config",
        format!("suggestion inconnue : {id}"),
    )
}

fn unknown_event(id: &str) -> ApiError {
    ApiError::new(
        StatusCode::NOT_FOUND,
        "config",
        format!("rendez-vous inconnu : {id}"),
    )
}

/// Une seule sorte d'événement pour toute mutation de planification : le client
/// relit la liste entière, il n'a pas à recomposer un état partiel.
fn publish(state: &ServerState) {
    state.mail.events().publish(Event {
        kind: "planning-updated",
        account_id: String::new(),
        folder_path: String::new(),
        report: None,
        new_mails: Vec::new(),
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// La même proposition écrite autrement tombe sur le même identifiant : le
    /// miroir du front n'a de sens que si l'insensibilité à la casse, aux espaces
    /// et à la ponctuation finale est complète.
    #[test]
    fn une_proposition_se_normalise_comme_cote_client() {
        for (raw, expected) in [
            ("  Répondre à Marc  ", "répondre à marc"),
            ("Envoyer le devis.", "envoyer le devis"),
            ("Envoyer le devis…", "envoyer le devis"),
            ("Envoyer le devis !!!", "envoyer le devis"),
            ("Envoyer le devis:;,.", "envoyer le devis"),
            ("Relancer\n\tle   client", "relancer le client"),
            ("", ""),
        ] {
            assert_eq!(normalize_proposal(raw), expected, "« {raw} »");
        }
    }

    /// Vecteurs calculés par le front (`suggestionId` de
    /// `src/lib/sync/merge.ts`) : le serveur doit rendre exactement ces
    /// identifiants, sinon un même mail lu des deux côtés produirait deux
    /// suggestions au lieu d'une.
    #[test]
    fn les_identifiants_correspondent_a_ceux_du_front() {
        for (suggestion, expected) in [
            (
                json!({ "mailId": "uid-42", "account": "perso", "proposal": "Répondre à Marc" }),
                "sg:N054ekTcGIGL2qf5lcvdh_",
            ),
            (
                json!({ "mailId": "uid-42", "account": "perso", "proposal": "Envoyer le devis." }),
                "sg:Blbh0VT_7vAfQhOlN1V5cz",
            ),
            (
                json!({
                    "mailId": "uid-7",
                    "account": "travail",
                    "proposal": "Réunion",
                    "kind": "event",
                    "date": "2026-12-01",
                    "start": "09:00",
                }),
                "sg:11yEX_1sIY9Lge8EW6BawW",
            ),
        ] {
            assert_eq!(
                suggestion_id(&suggestion).expect("identifiant"),
                expected,
                "suggestion {}",
                suggestion["proposal"]
            );
        }
    }

    #[test]
    fn la_meme_proposition_donne_le_meme_identifiant() {
        let first = json!({
            "mailId": "uid-42",
            "account": "perso",
            "proposal": "Répondre à Marc",
        });
        let second = json!({
            "mailId": "uid-42",
            "account": "perso",
            "proposal": "  répondre à marc!!  ",
        });
        let id = suggestion_id(&first).expect("identifiant");
        assert_eq!(suggestion_id(&second).expect("identifiant"), id);
        assert!(id.starts_with(SUGGESTION_PREFIX), "{id}");
        assert_eq!(id.len(), SUGGESTION_PREFIX.len() + ID_DIGEST_LENGTH);
        assert!(
            id[SUGGESTION_PREFIX.len()..]
                .chars()
                .all(|character| character.is_ascii_alphanumeric()
                    || character == '-'
                    || character == '_'),
            "identifiant non URL-safe : {id}"
        );
    }

    #[test]
    fn un_autre_mail_ou_un_autre_compte_change_l_identifiant() {
        let base = json!({
            "mailId": "uid-42",
            "account": "perso",
            "proposal": "Répondre à Marc",
        });
        let other_mail = json!({
            "mailId": "uid-43",
            "account": "perso",
            "proposal": "Répondre à Marc",
        });
        let other_account = json!({
            "mailId": "uid-42",
            "account": "travail",
            "proposal": "Répondre à Marc",
        });
        let base = suggestion_id(&base).expect("identifiant");
        assert_ne!(suggestion_id(&other_mail).expect("identifiant"), base);
        assert_ne!(suggestion_id(&other_account).expect("identifiant"), base);
    }

    /// Un rendez-vous se démarque par son créneau : deux réunions du même mail le
    /// même jour sont deux suggestions.
    #[test]
    fn un_rendez_vous_se_deduplique_sur_son_creneau() {
        let morning = json!({
            "mailId": "uid-42",
            "account": "perso",
            "proposal": "Réunion",
            "kind": "event",
            "date": "2026-12-01",
            "start": "09:00",
        });
        let afternoon = json!({
            "mailId": "uid-42",
            "account": "perso",
            "proposal": "Réunion",
            "kind": "event",
            "date": "2026-12-01",
            "start": "14:00",
        });
        assert_ne!(
            suggestion_id(&morning).expect("identifiant"),
            suggestion_id(&afternoon).expect("identifiant")
        );
    }

    #[test]
    fn un_identifiant_deja_calcule_est_repris_tel_quel() {
        let suggestion = json!({ "id": "sg:dejaCalcule", "mailId": "uid-42" });
        assert_eq!(
            suggestion_id(&suggestion).expect("identifiant"),
            "sg:dejaCalcule"
        );
    }

    #[test]
    fn sans_mail_id_ni_proposition_le_serveur_refuse() {
        let error = suggestion_id(&json!({ "account": "perso" })).expect_err("refus");
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        assert_eq!(error.kind(), "config");
        let error = suggestion_id(&json!({ "mailId": "uid-42" })).expect_err("refus");
        assert_eq!(error.kind(), "config");
    }

    #[test]
    fn une_tache_valide_sort_ses_colonnes() {
        let body = json!({
            "id": "ts:abc",
            "title": "Répondre à Marc",
            "state": "doing",
            "meta": "Aujourd'hui",
        });
        let checked = checked_task(&body).expect("tâche valide");
        assert_eq!(checked.id, "ts:abc");
        assert_eq!(checked.state, "doing");
        assert!(checked.payload.contains("\"Répondre à Marc\""));
    }

    #[test]
    fn un_etat_de_tache_inconnu_est_refuse() {
        let error = checked_task(&json!({ "id": "ts:abc", "state": "archived" }))
            .expect_err("état inconnu");
        assert_eq!(error.status(), StatusCode::BAD_REQUEST);
        assert_eq!(error.kind(), "config");
        let error = checked_task(&json!({ "id": "ts:abc" })).expect_err("état manquant");
        assert_eq!(error.kind(), "config");
        let error = checked_task(&json!({ "state": "todo" })).expect_err("identifiant manquant");
        assert_eq!(error.kind(), "config");
    }

    #[test]
    fn la_tache_d_une_suggestion_se_deduit_de_son_identifiant() {
        assert_eq!(promoted_task_id("sg:abcd1234"), "ts:abcd1234");
        assert_eq!(promoted_task_id("abcd1234"), "ts:abcd1234");
    }

    #[test]
    fn un_rendez_vous_complet_sort_son_identifiant() {
        let body = json!({
            "id": "evt-1",
            "date": "2026-12-01",
            "start": "09:00",
            "end": "09:30",
            "title": "Atelier couleur",
            "location": "Studio",
        });
        assert_eq!(checked_event(&body).expect("rendez-vous valide"), "evt-1");
    }

    /// Un rendez-vous arrivé sans son créneau ne doit pas entrer dans
    /// `server.db` : l'agenda du client ne saurait ni le placer ni l'afficher.
    #[test]
    fn un_rendez_vous_incomplet_est_refuse() {
        for body in [
            json!({ "id": "evt-1", "date": "2026-12-01", "start": "09:00", "end": "09:30" }),
            json!({ "id": "evt-1", "date": "2026-12-01", "start": "09:00", "title": "Atelier" }),
            json!({ "date": "2026-12-01", "start": "09:00", "end": "09:30", "title": "Atelier" }),
            json!({ "id": "  ", "date": "2026-12-01", "start": "09:00", "end": "09:30", "title": "Atelier" }),
            json!(["evt-1"]),
        ] {
            let error = checked_event(&body).expect_err("refus");
            assert_eq!(error.status(), StatusCode::BAD_REQUEST, "{body}");
            assert_eq!(error.kind(), "config", "{body}");
        }
    }
}
