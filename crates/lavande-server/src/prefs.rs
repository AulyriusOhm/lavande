//! `/api/prefs` : préférences utilisateur (JSON à schéma libre, synchronisées entre clients).

use std::collections::HashSet;
use std::sync::Arc;

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use lavande_mail_api::error::ApiError;
use lavande_mail_api::events::{self, Event};

use crate::db::{now_seconds, store_error};
use crate::state::ServerState;

/// Un document de préférences tient dans une requête : au-delà, le client
/// stocke autre chose (pièces jointes, cache) et n'a pas sa place ici. La borne
/// évite qu'un `PUT` accidentel remplisse `server.db`.
const PREFS_MAX_BYTES: usize = 256 * 1024;

pub fn router() -> Router<Arc<ServerState>> {
    Router::new().route("/api/prefs", get(prefs).put(put_prefs))
}

/// Les préférences enregistrées, `{}` quand rien ne l'a encore été : un client
/// qui arrive sur un serveur neuf reçoit un document vide, pas une erreur.
async fn prefs(State(state): State<Arc<ServerState>>) -> Result<Json<Value>, ApiError> {
    let document = match state.db.prefs().map_err(store_error)? {
        Some(stored) => serde_json::from_str(&stored).map_err(|error| {
            ApiError::internal(
                "store",
                format!("préférences stockées illisibles : {error}"),
            )
        })?,
        None => json!({}),
    };
    Ok(Json(json!({ "prefs": document })))
}

#[derive(Deserialize)]
struct PrefsBody {
    /// Facultatif au sens de `serde` : un corps sans `prefs` doit rendre
    /// l'enveloppe `{error, kind}` du reste de l'API.
    prefs: Option<Value>,
}

/// Remplace le document entier. Le client envoie ce qu'il veut voir persister,
/// il n'y a pas de fusion partielle à tenter : deux clients qui écrivent en même
/// temps doivent voir le dernier gagner, pas un mélange de leurs réglages.
async fn put_prefs(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<PrefsBody>,
) -> Result<Json<Value>, ApiError> {
    let (document, serialized) = checked_prefs(body.prefs)?;
    state
        .db
        .set_prefs(&serialized, now_seconds())
        .map_err(store_error)?;
    reconcile_mail_watchers(&state, &mail_disabled_from_value(&document)).await;
    state.mail.events().publish(Event {
        kind: "prefs-updated",
        account_id: String::new(),
        folder_path: String::new(),
        report: None,
        new_mails: Vec::new(),
    });
    Ok(Json(json!({ "prefs": document })))
}

/// Comptes dont le périmètre « Mails » est explicitement coupé dans `prefs.perimeters`.
pub fn mail_disabled_accounts(state: &ServerState) -> HashSet<String> {
    let Ok(Some(stored)) = state.db.prefs() else {
        return HashSet::new();
    };
    let Ok(document) = serde_json::from_str::<Value>(&stored) else {
        return HashSet::new();
    };
    mail_disabled_from_value(&document)
}

pub fn mail_disabled_from_value(document: &Value) -> HashSet<String> {
    let Some(perimeters) = document.get("perimeters").and_then(Value::as_object) else {
        return HashSet::new();
    };
    perimeters
        .iter()
        .filter_map(|(id, entry)| {
            let mails = entry.get("mails").and_then(Value::as_bool)?;
            (!mails).then(|| id.clone())
        })
        .collect()
}

/// Arrête la veille IDLE des comptes dont le périmètre Mails est coupé et la
/// relance pour ceux réactivés (hors comptes en attente d'authentification ou
/// sans INBOX synchronisée).
async fn reconcile_mail_watchers(state: &ServerState, disabled: &HashSet<String>) {
    for account_id in disabled {
        events::unwatch(&state.mail, account_id);
    }
    let Ok(stored) = state.mail.stored_accounts() else {
        return;
    };
    for account in stored {
        if account.needs_reauth || disabled.contains(&account.id) {
            continue;
        }
        if !events::inbox_synced(account.synced_folders.as_deref()) {
            continue;
        }
        if let Ok(config) = state.mail.account(&account.id).await {
            events::watch_account(&state.mail, config);
        }
    }
}

/// Document validé, avec sa forme sérialisée : le contrôle porte sur ce qui sera
/// réellement écrit, pas sur une estimation.
fn checked_prefs(document: Option<Value>) -> Result<(Value, String), ApiError> {
    let document =
        document.ok_or_else(|| ApiError::bad_request("config", "il manque « prefs »"))?;
    if !document.is_object() {
        return Err(ApiError::bad_request(
            "config",
            "« prefs » doit être un objet JSON",
        ));
    }
    let serialized = document.to_string();
    if serialized.len() > PREFS_MAX_BYTES {
        return Err(ApiError::bad_request(
            "config",
            format!(
                "préférences trop volumineuses : {} octets, {PREFS_MAX_BYTES} au plus",
                serialized.len()
            ),
        ));
    }
    Ok((document, serialized))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn un_document_de_preferences_se_serialise() {
        let (document, serialized) =
            checked_prefs(Some(json!({ "theme": "sombre" }))).expect("préférences valides");
        assert_eq!(document["theme"], "sombre");
        assert_eq!(serialized, "{\"theme\":\"sombre\"}");
    }

    #[test]
    fn un_document_absent_ou_non_objet_est_refuse() {
        for body in [None, Some(json!(["theme"]))] {
            let error = checked_prefs(body).expect_err("refus");
            assert_eq!(error.status(), axum::http::StatusCode::BAD_REQUEST);
            assert_eq!(error.kind(), "config");
        }
    }

    /// La borne compte des octets de JSON, pas des caractères : une préférence
    /// remplie d'accents pèse plus que sa longueur affichée.
    #[test]
    fn au_dela_de_256_ko_le_serveur_refuse() {
        let fitting = json!({ "note": "a".repeat(PREFS_MAX_BYTES - 64) });
        checked_prefs(Some(fitting)).expect("juste sous la borne");
        let oversized = json!({ "note": "a".repeat(PREFS_MAX_BYTES) });
        let error = checked_prefs(Some(oversized)).expect_err("au-delà de la borne");
        assert_eq!(error.status(), axum::http::StatusCode::BAD_REQUEST);
        assert_eq!(error.kind(), "config");
        assert!(
            error.message().contains(&PREFS_MAX_BYTES.to_string()),
            "{}",
            error.message()
        );
    }

    #[test]
    fn mail_disabled_extrait_uniquement_les_comptes_avec_mails_false() {
        let document = json!({
            "perimeters": {
                "google-cal": { "mails": false, "calendar": true, "contacts": false },
                "pro": { "mails": true, "calendar": true, "contacts": false },
                "incomplet": { "calendar": true }
            }
        });
        let disabled = mail_disabled_from_value(&document);
        assert!(disabled.contains("google-cal"));
        assert!(!disabled.contains("pro"));
        assert!(!disabled.contains("incomplet"));
        assert!(mail_disabled_from_value(&json!({})).is_empty());
    }
}
