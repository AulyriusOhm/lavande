//! Routes de planification (Phase 3 puis 5) : les tâches, les suggestions et les
//! rendez-vous, sur un état serveur complet mais jetable. Les rendez-vous sont
//! arrivés avec la Phase 5, quand le Webmail a cessé de passer par le moteur
//! CRDT pour lire et écrire son agenda.

mod common;

use axum::http::StatusCode;
use lavande_mail_api::events::Event;
use serde_json::{json, Value};
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::TryRecvError;

use common::{delete_planning, get_planning, post_planning, put_planning, server_state};

fn event(id: &str) -> Value {
    json!({
        "id": id,
        "date": "2026-12-01",
        "start": "09:00",
        "end": "09:30",
        "title": "Atelier couleur",
        "location": "Studio",
        "tone": 2,
    })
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

/// Un agenda neuf rend une liste vide, pas une erreur : le Webmail qui arrive
/// sur un serveur où personne n'a jamais planifié doit afficher un agenda vide.
#[tokio::test]
async fn un_agenda_vierge_rend_une_liste_vide() {
    let (_dir, server) = server_state().await;
    let (status, body) = get_planning(&server, "/api/planning/events").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "events": [] }));
}

/// Écrire un rendez-vous le publie et le relit tel quel, champs inconnus du
/// serveur compris : le JSON du client n'est pas réécrit au passage.
#[tokio::test]
async fn un_rendez_vous_ecrit_se_relit_et_publie_un_evenement() {
    let (_dir, server) = server_state().await;
    let mut events = server.mail.events().subscribe();
    let payload = json!({
        "id": "evt-1",
        "date": "2026-12-01",
        "start": "09:00",
        "end": "09:30",
        "title": "Atelier couleur",
        "attendees": ["Camille"],
        "caldav": { "sourceId": "pro", "uid": "abc" },
    });

    let (status, body) = put_planning(&server, "/api/planning/events/evt-1", payload.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "event": payload }));

    let (status, listed) = get_planning(&server, "/api/planning/events").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        listed,
        json!({ "events": [payload] }),
        "le rendez-vous revient tel qu'il a été écrit"
    );
    assert!(published(&mut events).contains(&"planning-updated".to_string()));
}

/// Deux écritures sur le même identifiant remplacent la ligne : la liste ne
/// grandit pas.
#[tokio::test]
async fn un_rendez_vous_reecrit_ne_se_duplique_pas() {
    let (_dir, server) = server_state().await;
    put_planning(&server, "/api/planning/events/evt-1", event("evt-1")).await;
    let mut moved = event("evt-1");
    moved["start"] = json!("14:00");
    let (status, _) = put_planning(&server, "/api/planning/events/evt-1", moved.clone()).await;
    assert_eq!(status, StatusCode::OK);

    let (_, listed) = get_planning(&server, "/api/planning/events").await;
    let events = listed["events"].as_array().expect("liste");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0], moved);
}

/// L'identifiant du corps et celui du chemin doivent coïncider, sinon un client
/// écraserait le rendez-vous d'un autre identifiant.
#[tokio::test]
async fn un_identifiant_de_rendez_vous_discordant_est_refuse() {
    let (_dir, server) = server_state().await;
    let (status, body) =
        put_planning(&server, "/api/planning/events/evt-autre", event("evt-1")).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["kind"], "config");
    let (_, listed) = get_planning(&server, "/api/planning/events").await;
    assert_eq!(listed, json!({ "events": [] }), "rien n'a été écrit");
}

/// Un rendez-vous sans créneau ou sans intitulé casserait l'agenda du client :
/// le serveur le refuse à l'entrée.
#[tokio::test]
async fn un_rendez_vous_incomplet_est_refuse() {
    let (_dir, server) = server_state().await;
    let mut without_title = event("evt-1");
    without_title
        .as_object_mut()
        .expect("objet")
        .remove("title");
    let mut without_end = event("evt-2");
    without_end.as_object_mut().expect("objet").remove("end");
    for (id, payload) in [("evt-1", without_title), ("evt-2", without_end)] {
        let (status, body) =
            put_planning(&server, &format!("/api/planning/events/{id}"), payload).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{id}");
        assert_eq!(body["kind"], "config", "{id}");
    }
    let (_, listed) = get_planning(&server, "/api/planning/events").await;
    assert_eq!(listed, json!({ "events": [] }));
}

/// Suppression : 204 puis 404, et chaque suppression réelle publie.
#[tokio::test]
async fn la_suppression_d_un_rendez_vous_rend_204_puis_404() {
    let (_dir, server) = server_state().await;
    put_planning(&server, "/api/planning/events/evt-1", event("evt-1")).await;
    let mut events = server.mail.events().subscribe();

    let (status, body) = delete_planning(&server, "/api/planning/events/evt-1").await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(body, Value::Null);
    assert!(published(&mut events).contains(&"planning-updated".to_string()));

    let (status, body) = delete_planning(&server, "/api/planning/events/evt-1").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["kind"], "config");
    assert!(
        !published(&mut events).contains(&"planning-updated".to_string()),
        "une suppression sans effet ne publie rien"
    );
}

/// Accepter lie la suggestion à la tâche réellement envoyée par le client ;
/// l'écarter ensuite ne doit pas effacer ce lien, et la dépromotion supprime
/// cette tâche-là.
#[tokio::test]
async fn accepter_puis_depromouvoir_une_suggestion_libere_sa_tache() {
    let (_dir, server) = server_state().await;
    let suggestion = json!({
        "mailId": "uid-1",
        "account": "perso",
        "proposal": "Répondre à Marc",
    });
    let (status, created) = post_planning(
        &server,
        "/api/planning/suggestions",
        json!({ "suggestion": suggestion }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let id = created["id"].as_str().expect("identifiant").to_string();
    let task = json!({ "id": "ts:task-client", "title": "Répondre à Marc", "state": "todo" });
    let accept_uri = format!("/api/planning/suggestions/{id}/accept");
    let (status, _) = post_planning(&server, &accept_uri, json!({ "task": task })).await;
    assert_eq!(status, StatusCode::OK);

    let dismiss_uri = format!("/api/planning/suggestions/{id}/dismiss");
    let (status, _) = post_planning(&server, &dismiss_uri, json!({})).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, listed) = get_planning(&server, "/api/planning/suggestions").await;
    assert_eq!(listed["suggestions"][0]["status"], "accepted");
    assert_eq!(listed["suggestions"][0]["task_id"], "ts:task-client");

    let unpromote_uri = format!("/api/planning/suggestions/{id}/unpromote");
    let (status, _) = post_planning(&server, &unpromote_uri, json!({})).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (_, tasks) = get_planning(&server, "/api/planning/tasks").await;
    assert_eq!(tasks["tasks"], json!([]));
    let (_, listed) = get_planning(&server, "/api/planning/suggestions").await;
    assert_eq!(listed["suggestions"][0]["status"], "pending");
}

/// Les rendez-vous et les tâches vivent dans deux tables : écrire l'un ne doit
/// pas toucher l'autre, et les deux listes se lisent indépendamment.
#[tokio::test]
async fn les_rendez_vous_ne_touchent_pas_aux_taches() {
    let (_dir, server) = server_state().await;
    common::put_planning(
        &server,
        "/api/planning/tasks/ts:1",
        json!({ "id": "ts:1", "title": "Répondre à Marc", "state": "todo" }),
    )
    .await;
    put_planning(&server, "/api/planning/events/evt-1", event("evt-1")).await;

    let (_, tasks) = get_planning(&server, "/api/planning/tasks").await;
    assert_eq!(tasks["tasks"].as_array().expect("tâches").len(), 1);
    let (_, listed) = get_planning(&server, "/api/planning/events").await;
    let events = listed["events"].as_array().expect("rendez-vous");
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["id"], "evt-1");
}
