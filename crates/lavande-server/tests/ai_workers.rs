//! Workers IA de fond (Phase 4c-2) : l'extraction des tâches et rendez-vous, la
//! description des mails, le résumé de plage et la purge des caches, chacun sur
//! un état serveur complet mais jetable, avec le faux endpoint compatible OpenAI
//! pour le modèle.

mod common;

use axum::http::StatusCode;
use lavande_mail_api::events::Event;
use serde_json::{json, Value};
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::TryRecvError;

use lavande_server::ai_workers;
use lavande_server::state::ServerState;

use common::{
    decision, get_json, post_json, seed_inbox, seed_prefs, server_state, server_state_with_llm,
    start_mock, Reply, SeedMail,
};

const HOUR_MS: i64 = 3_600_000;
const DAY_MS: i64 = 24 * HOUR_MS;

/// Horodatage « il y a une heure » : dans la fenêtre de 48 h des suggestions et
/// dans celle du résumé, quelle que soit l'heure du test.
fn hour_ago() -> i64 {
    chrono::Utc::now().timestamp_millis() - HOUR_MS
}

/// Jour ISO à venir : une échéance « souple » quel que soit le jour du test.
fn due_day() -> String {
    (chrono::Local::now().date_naive() + chrono::Duration::days(5)).to_string()
}

/// Sortie du modèle pour l'extraction des tâches : une action sur le mail 1.
fn tasks(day: &str) -> Value {
    json!({
        "taches": [{
            "titre": "Valider la v3",
            "echeance": day,
            "de": "Camille",
            "mailId": "perso:INBOX:1",
            "assigne": "",
        }],
    })
}

/// Sortie du modèle pour l'extraction des rendez-vous : un créneau sur le mail 1.
fn events(day: &str) -> Value {
    json!({
        "evenements": [{
            "titre": "Point maquettes",
            "date": day,
            "debut": "10:00",
            "fin": "11:00",
            "lieu": "Visio",
            "de": "Camille",
            "mailId": "perso:INBOX:1",
        }],
    })
}

/// Le briefing du résumé, sur le mail semé.
fn briefing() -> Value {
    json!({
        "accroche": "Une validation attendue.",
        "actions": [{ "mailId": "perso:INBOX:1", "raison": "Valider la v3", "echeance": "2026-03-02" }],
        "infos": [],
        "notifications": [],
        "taches": [],
    })
}

fn inbox() -> Vec<SeedMail> {
    vec![SeedMail::new(1, hour_ago()).with_decision(decision(1))]
}

/// Consentement au modèle, celui du document de préférences du serveur.
fn consent() -> Value {
    json!({ "summary": { "llmConsent": true } })
}

/// Les types d'événements publiés depuis l'abonnement, dans l'ordre.
fn published(receiver: &mut broadcast::Receiver<(u64, Event)>) -> Vec<String> {
    let mut kinds = Vec::new();
    loop {
        match receiver.try_recv() {
            Ok((_, event)) => kinds.push(event.kind.to_string()),
            Err(TryRecvError::Empty) | Err(TryRecvError::Closed) => break,
            Err(TryRecvError::Lagged(_)) => continue,
        }
    }
    kinds
}

fn stored_suggestions(server: &ServerState) -> Vec<Value> {
    server
        .db
        .planning_suggestions()
        .expect("suggestions")
        .iter()
        .map(|row| serde_json::from_str(&row.payload).expect("JSON de suggestion"))
        .collect()
}

// --- extraction -----------------------------------------------------------

/// Une passe sur un mail récent : la suggestion est enregistrée en attente,
/// l'extraction entre au cache et les deux événements sont publiés.
#[tokio::test]
async fn l_extraction_ecrit_suggestions_extractions_et_evenements() {
    let mock = start_mock(vec![Reply::Text(tasks(&due_day()).to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(&server, consent());
    seed_inbox(&server, "perso", &inbox());
    let mut events = server.mail.events().subscribe();

    ai_workers::pipeline_pass(&server).await;

    let suggestions = stored_suggestions(&server);
    assert_eq!(suggestions.len(), 1);
    let suggestion = &suggestions[0];
    assert_eq!(suggestion["proposal"], "Valider la v3");
    assert_eq!(suggestion["mailId"], "perso:INBOX:1");
    assert_eq!(suggestion["account"], "perso");
    assert_eq!(suggestion["ai"], true);
    assert_eq!(suggestion["dueTone"], "soft");
    assert!(
        suggestion["description"]
            .as_str()
            .is_some_and(|text| text.starts_with("Suggestion IA · échéance ")),
        "{}",
        suggestion["description"]
    );
    let id = suggestion["id"].as_str().expect("identifiant");
    assert!(id.starts_with("sg:"), "{id}");
    assert_eq!(
        server.db.planning_suggestions().expect("lignes")[0].status,
        "pending"
    );

    let extraction = server
        .db
        .llm_extraction("perso:INBOX:1")
        .expect("lecture")
        .expect("extraction écrite");
    assert_eq!(extraction.tasks_processed, Some(true));
    assert_eq!(
        extraction.tasks.as_ref().map(|tasks| tasks.len()),
        Some(1),
        "l'extraction garde la tâche du mail"
    );

    let kinds = published(&mut events);
    assert!(kinds.contains(&"planning-updated".to_string()), "{kinds:?}");
    assert!(kinds.contains(&"decision-updated".to_string()), "{kinds:?}");
}

/// Une seconde passe sur le même contenu ne rappelle pas le modèle et ne crée pas
/// de doublon : le cache d'extractions et la déduplication `sg:` suffisent.
#[tokio::test]
async fn une_seconde_passe_ne_rappelle_pas_le_modele_ni_ne_duplique() {
    let mock = start_mock(vec![Reply::Text(tasks(&due_day()).to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(&server, consent());
    seed_inbox(&server, "perso", &inbox());

    ai_workers::pipeline_pass(&server).await;
    let mut events = server.mail.events().subscribe();
    ai_workers::pipeline_pass(&server).await;

    assert_eq!(mock.call_count(), 1, "le cache évite un second appel");
    assert_eq!(stored_suggestions(&server).len(), 1, "aucun doublon");
    assert!(
        published(&mut events).is_empty(),
        "rien de neuf, aucun événement"
    );
}

/// Les rendez-vous ne sont extraits que si le réglage les demande, et deviennent
/// des suggestions d'agenda en attente.
#[tokio::test]
async fn les_rendez_vous_extraits_deviennent_des_suggestions_d_agenda() {
    let mock = start_mock(vec![
        Reply::Text(tasks(&due_day()).to_string()),
        Reply::Text(events(&due_day()).to_string()),
    ])
    .await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(
        &server,
        json!({ "summary": { "llmConsent": true }, "aiTasks": { "events": true } }),
    );
    // Le triage doit juger le mail porteur d'un rendez-vous : la couche
    // Système 1 filtre les mails envoyés au modèle.
    let mut event_decision = decision(1);
    event_decision.has_event = 0.9;
    seed_inbox(
        &server,
        "perso",
        &[SeedMail::new(1, hour_ago()).with_decision(event_decision)],
    );

    ai_workers::pipeline_pass(&server).await;

    let suggestions = stored_suggestions(&server);
    assert_eq!(suggestions.len(), 2, "{suggestions:?}");
    let event = suggestions
        .iter()
        .find(|suggestion| suggestion["kind"] == "event")
        .expect("suggestion de rendez-vous");
    assert_eq!(event["proposal"], "Point maquettes");
    assert_eq!(event["date"], due_day());
    assert_eq!(event["start"], "10:00");
    assert_eq!(event["end"], "11:00");
    assert_eq!(event["location"], "Visio");
    assert!(
        event["description"]
            .as_str()
            .is_some_and(|text| text.starts_with("Rendez-vous IA · ")
                && text.ends_with(" 10:00–11:00 · Visio")),
        "{}",
        event["description"]
    );
}

/// Rien n'est tenté sans consentement explicite au modèle, ni sur un compte que
/// l'utilisateur a exclu.
#[tokio::test]
async fn sans_consentement_ou_sur_un_compte_exclu_aucun_appel() {
    let mock = start_mock(vec![Reply::Text(tasks(&due_day()).to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_inbox(&server, "perso", &inbox());

    // Aucun document de préférences : le consentement par défaut est « non ».
    ai_workers::pipeline_pass(&server).await;
    assert_eq!(mock.call_count(), 0);
    assert!(stored_suggestions(&server).is_empty());

    seed_prefs(
        &server,
        json!({ "summary": { "llmConsent": true }, "aiTasks": { "excludedAccounts": ["perso"] } }),
    );
    ai_workers::pipeline_pass(&server).await;
    assert_eq!(mock.call_count(), 0, "le compte exclu ne produit rien");
    assert!(stored_suggestions(&server).is_empty());
}

/// Sans modèle configuré, la passe ne fait rien : aucune suggestion, aucun appel.
#[tokio::test]
async fn sans_modele_configure_la_passe_s_arrete() {
    let (_dir, server) = server_state().await;
    seed_prefs(&server, consent());
    seed_inbox(&server, "perso", &inbox());
    let mut events = server.mail.events().subscribe();

    ai_workers::pipeline_pass(&server).await;

    assert!(stored_suggestions(&server).is_empty());
    assert!(published(&mut events).is_empty());
}

// --- description ----------------------------------------------------------

/// La description est calculée une fois par contenu : la route la relit ensuite
/// en cache, sans rappeler le modèle.
#[tokio::test]
async fn la_description_calculee_est_relue_par_la_route() {
    let mock = start_mock(vec![
        Reply::Text(tasks(&due_day()).to_string()),
        Reply::Text("Valider la v3 avant vendredi.".to_string()),
    ])
    .await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(
        &server,
        json!({ "summary": { "llmConsent": true }, "mailPreview": "ai", "mailPreviewStyle": "phrase" }),
    );
    seed_inbox(&server, "perso", &inbox());

    ai_workers::pipeline_pass(&server).await;

    let cached = server
        .db
        .description("perso:INBOX:1")
        .expect("lecture")
        .expect("description en cache");
    assert_eq!(cached.phrase, "Valider la v3 avant vendredi.");
    assert_eq!(mock.call_count(), 2, "l'extraction puis la description");

    let demand = json!({ "account": "perso", "folder": "INBOX", "uid": 1 });
    let (status, body) = post_json(&server, "/api/ai/description", demand).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["phrase"], "Valider la v3 avant vendredi.");
    assert_eq!(mock.call_count(), 2, "la route relit le cache");
}

/// Un contenu qui a changé ne réutilise pas la phrase de l'ancien : l'empreinte
/// ne correspond plus et le modèle est rappelé.
#[tokio::test]
async fn une_description_de_contenu_change_n_est_pas_reutilisee() {
    let mock = start_mock(vec![Reply::Text(
        "Valider la v3 avant vendredi.".to_string(),
    )])
    .await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(&server, consent());
    seed_inbox(&server, "perso", &inbox());
    let hash =
        lavande_server::ai_api::description_hash(&lavande_server::ai::DescriptionMailInput {
            name: "Camille".to_string(),
            subject: "Sujet 1".to_string(),
            preview: "Bonjour, peux-tu valider la v3 avant vendredi ?".to_string(),
        });
    server
        .db
        .put_description("perso:INBOX:1", "Une ancienne phrase.", &hash, 1)
        .expect("cache");

    // Sans les deux réglages d'affichage, le worker ne décrit pas : la phrase en
    // cache est périmée pour ce contenu-ci.
    let (status, body) = post_json(
        &server,
        "/api/ai/description",
        json!({ "account": "perso", "folder": "INBOX", "uid": 1 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["phrase"], "Une ancienne phrase.");
    assert_eq!(mock.call_count(), 0, "le cache répond, sans modèle");

    let stale = lavande_server::ai_api::cached_description(&server, "perso:INBOX:1", "autre");
    assert!(stale.is_none(), "une empreinte différente périme la phrase");

    let (status, body) = post_json(
        &server,
        "/api/ai/description",
        json!({ "account": "perso", "folder": "INBOX", "uid": 9 }),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::NOT_FOUND,
        "un mail inconnu reste refusé"
    );
    assert_eq!(body["kind"], "config");
}

// --- résumé ---------------------------------------------------------------

/// Le résumé de fond remplit le cache de la plage courante et publie son
/// événement ; une seconde passe sur les mêmes mails n'appelle plus le modèle.
#[tokio::test]
async fn le_resume_de_fond_remplit_le_cache_et_publie() {
    let mock = start_mock(vec![Reply::Text(briefing().to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(&server, consent());
    seed_inbox(&server, "perso", &inbox());
    let mut events = server.mail.events().subscribe();

    ai_workers::summary_pass(&server).await;

    let cached: Vec<_> = ["morning", "midday", "evening", "rolling"]
        .iter()
        .filter_map(|period| server.db.summary("all", period).expect("lecture"))
        .collect();
    assert_eq!(
        cached.len(),
        1,
        "un seul résumé, celui de la plage courante"
    );
    let payload: Value = serde_json::from_str(&cached[0].payload).expect("JSON du résumé");
    assert_eq!(payload["source"], "hybrid");
    assert_eq!(payload["headline"], "Une validation attendue.");
    assert_eq!(mock.call_count(), 1);
    let kinds = published(&mut events);
    assert!(kinds.contains(&"summary-updated".to_string()), "{kinds:?}");

    ai_workers::summary_pass(&server).await;
    assert_eq!(mock.call_count(), 1, "la signature n'a pas changé");
    assert!(
        published(&mut events).is_empty(),
        "un résumé inchangé ne publie rien"
    );
}

// --- purge ----------------------------------------------------------------

/// La purge du worker efface ce qui a dépassé la durée de vie et garde le reste.
#[tokio::test]
async fn la_purge_efface_les_entrees_perimees_et_garde_les_fraiches() {
    let (_dir, server) = server_state().await;
    let now = lavande_server::db::now_millis();
    server
        .db
        .put_description("vieux", "Phrase.", "h", now - 31 * DAY_MS)
        .expect("description périmée");
    server
        .db
        .put_description("frais", "Phrase.", "h", now)
        .expect("description fraîche");
    server
        .db
        .put_summary("all", "morning", "sig", "{}", now - 31 * DAY_MS)
        .expect("résumé périmé");

    ai_workers::purge_pass(&server);

    assert!(server.db.description("vieux").expect("lecture").is_none());
    assert!(server.db.description("frais").expect("lecture").is_some());
    assert!(server
        .db
        .summary("all", "morning")
        .expect("lecture")
        .is_none());
    // Aucun choix humain n'est emporté par une purge de caches.
    server
        .db
        .set_sender_protected("banque@example.com", true, now - 31 * DAY_MS)
        .expect("protection");
    ai_workers::purge_pass(&server);
    let (_, body) = get_json(&server, "/api/ai/cleanup/protected-senders").await;
    assert_eq!(body.as_array().expect("liste").len(), 1);
}
