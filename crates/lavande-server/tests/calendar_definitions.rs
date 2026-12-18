//! Définitions de calendriers et abonnements ICS du mode client-serveur : la
//! liste que le front gardait pour lui passe côté serveur, qui relaie les ICS
//! dans le même cache que CalDAV et Google. Un abonnement servi en boucle locale
//! joue le fournisseur d'ICS.

mod common;

use axum::http::StatusCode;
use axum::routing::get;
use axum::Router;
use chrono::{Duration, Utc};
use serde_json::{json, Value};
use tokio::sync::broadcast::error::TryRecvError;

use common::{get_calendar, post_calendar, put_calendar, server_state};

/// Un calendrier d'une journée, daté de demain pour rester dans la fenêtre que
/// `parse_events` relit autour d'aujourd'hui.
fn ics_body(summary: &str) -> String {
    let day = Utc::now().date_naive() + Duration::days(1);
    let start = day.format("%Y%m%d").to_string();
    format!(
        "BEGIN:VCALENDAR\r\n\
         VERSION:2.0\r\n\
         BEGIN:VEVENT\r\n\
         UID:evt-1\r\n\
         SUMMARY:{summary}\r\n\
         DTSTART:{start}T090000\r\n\
         DTEND:{start}T100000\r\n\
         END:VEVENT\r\n\
         END:VCALENDAR\r\n"
    )
}

/// Faux serveur d'abonnement : rend le calendrier sur `/cal.ics`.
async fn start_ics(body: String) -> String {
    let router = Router::new().route(
        "/cal.ics",
        get(move || {
            let body = body.clone();
            async move { body }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind du faux serveur ICS");
    let address = listener.local_addr().expect("adresse locale");
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    format!("http://{address}/cal.ics")
}

fn definition(id: &str, name: &str, source: Value) -> Value {
    json!({ "id": id, "name": name, "tone": 1, "source": source })
}

/// Les types d'événements publiés depuis l'abonnement, dans l'ordre.
fn published(
    receiver: &mut tokio::sync::broadcast::Receiver<(u64, lavande_mail_api::events::Event)>,
) -> Vec<String> {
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

/// Un serveur neuf n'a aucune définition : le client reçoit une liste vide, pas
/// une erreur.
#[tokio::test]
async fn un_serveur_neuf_rend_une_liste_vide() {
    let (_dir, server) = server_state().await;
    let (status, body) = get_calendar(&server, "/api/calendar/definitions").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "definitions": [], "initialized": false }));
    let path = "/api/calendar/definitions";
    let (status, _) = put_calendar(&server, path, json!({ "definitions": [] })).await;
    assert_eq!(status, StatusCode::OK);
    let (_, empty) = get_calendar(&server, path).await;
    assert_eq!(empty, json!({ "definitions": [], "initialized": true }));
}

/// La liste écrite se relit telle quelle, publiée sous son propre type SSE.
#[tokio::test]
async fn les_definitions_ecrites_se_relisent_et_publient_un_evenement() {
    let (_dir, server) = server_state().await;
    let mut events = server.mail.events().subscribe();
    let definitions = vec![
        definition(
            "perso",
            "Perso",
            json!({ "kind": "ics", "url": "https://exemple.test/perso.ics" }),
        ),
        definition(
            "pro",
            "Pro",
            json!({ "kind": "caldav", "sourceId": "pro", "accountId": "a" }),
        ),
        definition("local", "Local", json!({ "kind": "local" })),
    ];

    let (status, body) = put_calendar(
        &server,
        "/api/calendar/definitions",
        json!({ "definitions": definitions }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!({ "definitions": definitions }));

    let (status, listed) = get_calendar(&server, "/api/calendar/definitions").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        listed,
        json!({ "definitions": definitions, "initialized": true })
    );
    assert!(published(&mut events).contains(&"calendars-updated".to_string()));
}

/// Une définition incomplète ou une enveloppe qui n'est pas un tableau est
/// refusée : le serveur ne garde que des listes qu'il sait relire.
#[tokio::test]
async fn une_liste_invalide_est_refusee_en_400() {
    let (_dir, server) = server_state().await;
    for body in [
        json!({}),
        json!({ "definitions": { "id": "perso" } }),
        json!({ "definitions": [{ "name": "Perso", "tone": 1 }] }),
        json!({ "definitions": [{ "id": "perso", "name": "Perso" }] }),
        json!({ "definitions": [{ "id": "perso", "tone": 1 }] }),
    ] {
        let (status, answer) =
            put_calendar(&server, "/api/calendar/definitions", body.clone()).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "corps {body}");
        assert_eq!(answer["kind"], "config");
    }
    let (status, listed) = get_calendar(&server, "/api/calendar/definitions").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        listed,
        json!({ "definitions": [], "initialized": false }),
        "un refus n'écrit rien"
    );
}

/// Un abonnement ICS est relu par le cache comme les sources CalDAV : même
/// réponse `/api/calendar/events`, source préfixée par son type.
#[tokio::test]
async fn un_abonnement_ics_remplit_le_cache() {
    let (_dir, server) = server_state().await;
    let url = start_ics(ics_body("Atelier couleur")).await;
    let definitions = vec![definition(
        "perso",
        "Perso",
        json!({ "kind": "ics", "url": url }),
    )];
    let (status, _) = put_calendar(
        &server,
        "/api/calendar/definitions",
        json!({ "definitions": definitions }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, report) = post_calendar(&server, "/api/calendar/refresh").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(report["refreshed"], 1, "{report}");

    let (status, body) = get_calendar(&server, "/api/calendar/events").await;
    assert_eq!(status, StatusCode::OK);
    let sources = body["sources"].as_array().expect("sources");
    let perso = sources
        .iter()
        .find(|source| source["id"] == "ics:perso")
        .expect("source ICS au cache");
    assert_eq!(perso["name"], "Perso");
    assert_eq!(perso["kind"], "ics");
    assert_eq!(perso["events"][0]["title"], "Atelier couleur");
}

/// Une URL qui ne répond pas laisse le cache intact et ne fait pas échouer le
/// passage : les autres sources sont rafraîchies quand même.
#[tokio::test]
async fn un_abonnement_injoignable_laisse_le_cache_intact() {
    let (_dir, server) = server_state().await;
    let definitions = vec![definition(
        "perso",
        "Perso",
        json!({ "kind": "ics", "url": "http://127.0.0.1:9/absent.ics" }),
    )];
    put_calendar(
        &server,
        "/api/calendar/definitions",
        json!({ "definitions": definitions }),
    )
    .await;

    let (status, report) = post_calendar(&server, "/api/calendar/refresh").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(report["refreshed"], 0, "{report}");
    let (_, body) = get_calendar(&server, "/api/calendar/events").await;
    assert_eq!(body, json!({ "sources": [] }));
}

/// Retirer un abonnement ICS des définitions purge son entrée du cache au
/// rafraîchissement suivant : un calendrier supprimé ne survit pas à vie.
#[tokio::test]
async fn un_abonnement_ics_supprime_est_purge_du_cache() {
    let (_dir, server) = server_state().await;
    let url = start_ics(ics_body("Séminaire")).await;
    let definitions = vec![definition(
        "equipe",
        "Équipe",
        json!({ "kind": "ics", "url": url }),
    )];
    let (status, _) = put_calendar(
        &server,
        "/api/calendar/definitions",
        json!({ "definitions": definitions }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = post_calendar(&server, "/api/calendar/refresh").await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get_calendar(&server, "/api/calendar/events").await;
    assert_eq!(body["sources"].as_array().expect("sources").len(), 1);

    // Suppression de la définition : le refresh suivant doit purger le cache.
    let (status, _) = put_calendar(
        &server,
        "/api/calendar/definitions",
        json!({ "definitions": [] }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = post_calendar(&server, "/api/calendar/refresh").await;
    assert_eq!(status, StatusCode::OK);
    let (_, body) = get_calendar(&server, "/api/calendar/events").await;
    assert_eq!(body, json!({ "sources": [] }));
}

/// Un rafraîchissement déjà en cours ne fait pas attendre le client : la route
/// rend la main immédiatement.
#[tokio::test]
async fn un_rafraichissement_deja_en_cours_rend_la_main_sans_attendre() {
    let (_dir, server) = server_state().await;
    let _guard = server.calendar_refresh_lock.lock().await;
    let started = std::time::Instant::now();
    let (status, report) = post_calendar(&server, "/api/calendar/refresh").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(report["refreshed"], 0);
    assert!(started.elapsed() < std::time::Duration::from_secs(1));
}

/// Une URL ICS doit utiliser http(s) : file:// ou javascript: sont refusées.
#[tokio::test]
async fn une_url_ics_non_http_est_refusee() {
    let (_dir, server) = server_state().await;
    for bad in [
        "file:///etc/passwd",
        "ftp://exemple.test/a.ics",
        "javascript:alert(1)",
    ] {
        let (status, body) = put_calendar(
            &server,
            "/api/calendar/definitions",
            json!({
                "definitions": [definition("bad", "Mauvais", json!({ "kind": "ics", "url": bad }))]
            }),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{bad} → {body}");
        assert_eq!(body["kind"], "config");
    }
}
