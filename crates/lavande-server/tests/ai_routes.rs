//! Routes IA du serveur (Phase 4c) : résumé mis en cache, analyse à la demande,
//! description, rédaction de réponse, choix du mode Nettoyage, expéditeurs
//! protégés et compteurs d'usage — chaque cas sur un état serveur complet mais
//! jetable, avec le faux endpoint compatible OpenAI pour le modèle.

mod common;

use axum::http::StatusCode;
use serde_json::{json, Value};

use lavande_server::state::ServerState;

use common::{
    decision, delete_json, get_json, post_json, put_json, seed_inbox, seed_prefs, server_state,
    server_state_with_llm, start_mock, Reply, SeedMail,
};

const HOUR_MS: i64 = 3_600_000;

/// Horodatage « il y a une heure » : à toute heure du jour, un mail d'une heure
/// tombe dans la fenêtre du résumé courant (matin, midi ou soir).
fn hour_ago() -> i64 {
    chrono::Utc::now().timestamp_millis() - HOUR_MS
}

fn briefings() -> Value {
    json!({
        "accroche": "Deux mails, une action attendue.",
        "actions": [{ "mailId": "perso:INBOX:1", "raison": "Valider la v3" }],
        "infos": [{ "mailId": "perso:INBOX:2", "raison": "Compte rendu à lire" }],
        "notifications": [],
        "taches": [],
    })
}

/// Extraction d'analyse : une tâche, aucun rendez-vous, donc aucun conflit ni
/// brouillon de réponse.
fn extraction() -> Value {
    json!({
        "taches": [{ "titre": "Envoyer le devis", "echeance": "2026-03-02", "de": "Camille", "mailId": "perso:INBOX:1", "assigne": "" }],
        "evenements": [],
    })
}

fn inbox() -> Vec<SeedMail> {
    vec![
        SeedMail::new(1, hour_ago()).with_decision(decision(1)),
        SeedMail::new(2, hour_ago()).with_decision(decision(2)),
    ]
}

// --- résumé ---------------------------------------------------------------

/// Sans modèle configuré, le résumé vient de la couche Système 1 (les décisions
/// déjà en base) et n'est pas mis en cache : il ne coûte rien à recalculer.
#[tokio::test]
async fn le_resume_sans_modele_vient_des_decisions_et_n_est_pas_garde() {
    let (_dir, server) = server_state().await;
    seed_inbox(&server, "perso", &inbox());

    let (status, body) = post_json(&server, "/api/ai/summary", json!({ "account": "perso" })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["source"], "decision");
    assert_eq!(body["mailCount"], 2);
    let mut ids: Vec<String> = body["mailIds"]
        .as_array()
        .expect("identifiants")
        .iter()
        .map(|id| id.as_str().expect("chaîne").to_string())
        .collect();
    ids.sort();
    assert_eq!(ids, ["perso:INBOX:1", "perso:INBOX:2"]);
    for period in ["morning", "midday", "evening", "rolling"] {
        assert!(
            server
                .db
                .summary("perso", period)
                .expect("lecture")
                .is_none(),
            "un résumé sans modèle ne doit pas être gardé ({period})"
        );
    }
}

/// Sans décision ni modèle, il ne reste que le repli local — le même que le front
/// quand aucun triage n'a encore tourné.
#[tokio::test]
async fn le_resume_sans_decision_ni_modele_est_le_repli_local() {
    let (_dir, server) = server_state().await;
    seed_inbox(
        &server,
        "vide",
        &[SeedMail::new(1, hour_ago()), SeedMail::new(2, hour_ago())],
    );

    let (status, body) = post_json(&server, "/api/ai/summary", json!({ "account": "vide" })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["source"], "fallback");
    assert_eq!(body["mailCount"], 2);
    assert!(body["headline"]
        .as_str()
        .expect("accroche")
        .contains("2 mails"));
}

/// Avec le consentement LLM et des décisions Système 1, le résumé est hybride :
/// il est gardé, et un second `GET` le rend sans rappeler le modèle.
#[tokio::test]
async fn un_resume_hybride_est_garde_puis_relu_sans_nouvel_appel() {
    let mock = start_mock(vec![Reply::Text(briefings().to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(&server, json!({ "summary": { "llmConsent": true } }));
    seed_inbox(&server, "perso", &inbox());

    let (status, body) = post_json(&server, "/api/ai/summary", json!({ "account": "perso" })).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["source"], "hybrid");
    assert_eq!(body["groups"]["actions"][0]["mailId"], "perso:INBOX:1");
    assert_eq!(body["groups"]["actions"][0]["reason"], "Valider la v3");
    assert_eq!(mock.call_count(), 1);

    let (status, cached) = get_json(&server, "/api/ai/summary?account=perso").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cached, body, "le cache rend le résumé à l'identique");
    assert_eq!(mock.call_count(), 1, "le cache évite un second appel");
}

/// `force` refait la passe, comme le bouton « Régénérer » du front.
#[tokio::test]
async fn regenerer_le_resume_rappelle_le_modele() {
    let mock = start_mock(vec![Reply::Text(briefings().to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(&server, json!({ "summary": { "llmConsent": true } }));
    seed_inbox(&server, "perso", &inbox());

    post_json(&server, "/api/ai/summary", json!({ "account": "perso" })).await;
    let (status, _) = post_json(
        &server,
        "/api/ai/summary",
        json!({ "account": "perso", "force": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(mock.call_count(), 2);
}

/// Une période qui n'est pas celle de l'horloge n'a pas de sens : le moteur ne
/// résume que la plage en cours, et la refuser vaut mieux que rendre un résumé
/// étiqueté autrement que ce qui a été demandé.
#[tokio::test]
async fn une_periode_hors_fenetre_ou_inconnue_est_refusee() {
    let (_dir, server) = server_state().await;
    let (status, body) = get_json(&server, "/api/ai/summary?account=perso&period=matin").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["kind"], "config");

    // Réglage par défaut : mode « period », donc jamais de plage glissante.
    let (status, body) = get_json(&server, "/api/ai/summary?account=perso&period=rolling").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["kind"], "config");

    let (status, body) =
        post_json(&server, "/api/ai/summary", json!({ "account": "inconnu" })).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["kind"], "config");
}

/// Le résumé publie son événement SSE une fois régénéré : les autres clients
/// relisent sans deviner.
#[tokio::test]
async fn le_resume_regenere_publie_summary_updated() {
    let mock = start_mock(vec![Reply::Text(briefings().to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_prefs(&server, json!({ "summary": { "llmConsent": true } }));
    seed_inbox(&server, "perso", &inbox());

    let mut events = server.mail.events().subscribe();
    post_json(&server, "/api/ai/summary", json!({ "account": "perso" })).await;

    let (_, first) = events.try_recv().expect("événement publié");
    assert_eq!(first.kind, "summary-updated");
    // L'extraction écrite en cache annonce aussi aux clients que leurs
    // descriptions peuvent changer.
    let (_, second) = events.try_recv().expect("extraction écrite en cache");
    assert_eq!(second.kind, "decision-updated");
}

// --- analyse --------------------------------------------------------------

#[tokio::test]
async fn une_analyse_avec_modele_se_garde_et_se_relit() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_inbox(&server, "perso", &inbox());

    let demand = json!({ "account": "perso", "folder": "INBOX", "uid": 1 });
    let (status, body) = post_json(&server, "/api/ai/analyse", demand.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["source"], "llm");
    assert_eq!(body["mailId"], "perso:INBOX:1");
    assert_eq!(body["tasks"][0]["title"], "Envoyer le devis");
    assert_eq!(body["tasks"][0]["mailId"], "perso:INBOX:1");
    assert_eq!(mock.call_count(), 1);

    let (status, cached) =
        get_json(&server, "/api/ai/analyse?account=perso&folder=INBOX&uid=1").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cached, body);
    assert_eq!(
        mock.call_count(),
        1,
        "l'analyse en cache n'appelle pas le modèle"
    );
}

/// Sans modèle, l'analyse est le résultat local de la Phase 4b : rien à garder,
/// et le `GET` répond qu'il n'y a pas de cache plutôt qu'une analyse vide.
#[tokio::test]
async fn une_analyse_sans_modele_reste_locale_et_hors_cache() {
    let (_dir, server) = server_state().await;
    seed_inbox(&server, "perso", &inbox());

    let (status, body) = post_json(
        &server,
        "/api/ai/analyse",
        json!({ "account": "perso", "folder": "INBOX", "uid": 1 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["source"], "local");

    let (status, body) =
        get_json(&server, "/api/ai/analyse?account=perso&folder=INBOX&uid=1").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["kind"], "config");
}

#[tokio::test]
async fn une_analyse_sur_un_mail_ou_un_compte_inconnu_est_refusee() {
    let (_dir, server) = server_state().await;
    seed_inbox(&server, "perso", &inbox());

    let (status, body) = post_json(
        &server,
        "/api/ai/analyse",
        json!({ "account": "perso", "folder": "INBOX", "uid": 99 }),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["kind"], "config");

    let (status, body) = post_json(&server, "/api/ai/analyse", json!({ "account": "perso" })).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["kind"], "config");
}

// --- description et rédaction de réponse ----------------------------------

#[tokio::test]
async fn la_description_rend_une_phrase_ou_null() {
    let (_dir, server) = server_state().await;
    seed_inbox(&server, "perso", &inbox());
    let demand = json!({ "account": "perso", "folder": "INBOX", "uid": 1 });
    let (status, body) = post_json(&server, "/api/ai/description", demand.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["phrase"].is_null(), "sans modèle, aucune phrase");

    let mock = start_mock(vec![Reply::Text(
        "  Valider la v3 avant vendredi.  ".to_string(),
    )])
    .await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_inbox(&server, "perso", &inbox());
    let (status, body) = post_json(&server, "/api/ai/description", demand).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["phrase"], "Valider la v3 avant vendredi.");
}

/// Un échec du modèle rend `null`, jamais une erreur : le client retombe sur son
/// extrait local, comme avec le front.
#[tokio::test]
async fn une_description_en_echec_rend_null() {
    let mock = start_mock(vec![Reply::Failure]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_inbox(&server, "perso", &inbox());

    let (status, body) = post_json(
        &server,
        "/api/ai/description",
        json!({ "account": "perso", "folder": "INBOX", "uid": 1 }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["phrase"].is_null());
}

#[tokio::test]
async fn la_redaction_de_reponse_demande_un_modele() {
    let (_dir, server) = server_state().await;
    seed_inbox(&server, "perso", &inbox());
    let demand = json!({
        "account": "perso",
        "folder": "INBOX",
        "uid": 1,
        "brief": "Confirmer le rendez-vous",
    });
    let (status, body) = post_json(&server, "/api/ai/assist", demand.clone()).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(body["kind"], "llm");

    let mock = start_mock(vec![Reply::Text(
        "Bonjour Camille, je confirme.".to_string(),
    )])
    .await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_inbox(&server, "perso", &inbox());
    let (status, body) = post_json(&server, "/api/ai/assist", demand).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["text"], "Bonjour Camille, je confirme.");
    let calls = mock.calls();
    assert!(calls[0]
        .user
        .contains("Consigne pour la réponse : Confirmer le rendez-vous"));
    assert!(calls[0]
        .user
        .contains("Destinataire : Camille <camille@example.com>"));
}

// --- états du mode Nettoyage ----------------------------------------------

#[tokio::test]
async fn un_choix_de_nettoyage_s_ecrit_se_relit_et_se_supprime() {
    let (_dir, server) = server_state().await;
    let (status, body) = post_json(
        &server,
        "/api/ai/cleanup/reviews",
        json!({ "mailKey": "perso:INBOX:1", "messageId": "<1@x>", "action": "kept" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["mailKey"], "perso:INBOX:1");
    assert_eq!(body["action"], "kept");
    assert!(body["reviewedAt"].as_i64().expect("date") > 0);

    let (status, body) = get_json(&server, "/api/ai/cleanup/reviews").await;
    assert_eq!(status, StatusCode::OK);
    let reviews = body.as_array().expect("tableau");
    assert_eq!(reviews.len(), 1);
    assert_eq!(reviews[0]["messageId"], "<1@x>");

    // Le dernier geste l'emporte, sans dupliquer la ligne.
    post_json(
        &server,
        "/api/ai/cleanup/reviews",
        json!({ "mailKey": "perso:INBOX:1", "action": "trashed" }),
    )
    .await;
    let (_, body) = get_json(&server, "/api/ai/cleanup/reviews").await;
    assert_eq!(body.as_array().expect("tableau").len(), 1);
    assert_eq!(body[0]["action"], "trashed");

    let (status, _) =
        delete_json(&server, "/api/ai/cleanup/reviews?mailKey=perso%3AINBOX%3A1").await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, body) =
        delete_json(&server, "/api/ai/cleanup/reviews?mailKey=perso%3AINBOX%3A1").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(body["kind"], "config");
    let (_, body) = get_json(&server, "/api/ai/cleanup/reviews").await;
    assert!(body.as_array().expect("tableau").is_empty());
}

#[tokio::test]
async fn un_choix_de_nettoyage_invalide_est_refuse() {
    let (_dir, server) = server_state().await;
    let (status, body) = post_json(
        &server,
        "/api/ai/cleanup/reviews",
        json!({ "mailKey": "perso:INBOX:1", "action": "perdu" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["kind"], "config");

    let (status, body) = post_json(
        &server,
        "/api/ai/cleanup/reviews",
        json!({ "action": "kept" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["kind"], "config");
}

#[tokio::test]
async fn un_expediteur_protege_est_normalise_et_liste() {
    let (_dir, server) = server_state().await;
    let (status, body) = put_json(
        &server,
        "/api/ai/cleanup/protected-senders",
        json!({ "sender": "  Banque@Example.com ", "protected": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body["sender"], "banque@example.com");
    assert_eq!(body["protected"], true);

    put_json(
        &server,
        "/api/ai/cleanup/protected-senders",
        json!({ "sender": "ami@example.com", "protected": true }),
    )
    .await;
    let (status, body) = get_json(&server, "/api/ai/cleanup/protected-senders").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(body, json!(["ami@example.com", "banque@example.com"]));

    put_json(
        &server,
        "/api/ai/cleanup/protected-senders",
        json!({ "sender": "ami@example.com", "protected": false }),
    )
    .await;
    let (_, body) = get_json(&server, "/api/ai/cleanup/protected-senders").await;
    assert_eq!(body, json!(["banque@example.com"]));

    let (status, body) = put_json(
        &server,
        "/api/ai/cleanup/protected-senders",
        json!({ "sender": " ", "protected": true }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(body["kind"], "config");
}

// --- compteurs ------------------------------------------------------------

/// Les jetons annoncés par le modèle s'additionnent dans les compteurs du
/// processus, que la route recopie dans `server.db`.
#[tokio::test]
async fn les_jetons_consommes_s_additionnent_dans_les_compteurs() {
    let mock = start_mock(vec![Reply::Text("Court.".to_string())]).await;
    let (_dir, server) = server_state_with_llm(&mock).await;
    seed_inbox(&server, "perso", &inbox());
    let before = usage(&server).await;

    post_json(
        &server,
        "/api/ai/description",
        json!({ "account": "perso", "folder": "INBOX", "uid": 1 }),
    )
    .await;
    let after_one = usage(&server).await;
    assert!(
        after_one.0 >= before.0 + 11,
        "les jetons d'invite s'ajoutent : {} → {}",
        before.0,
        after_one.0
    );
    assert!(after_one.1 >= before.1 + 7);

    post_json(
        &server,
        "/api/ai/description",
        json!({ "account": "perso", "folder": "INBOX", "uid": 2 }),
    )
    .await;
    let after_two = usage(&server).await;
    assert!(after_two.0 >= after_one.0 + 11);
    assert!(after_two.2, "les compteurs repartent du démarrage");
}

/// `(prompt, completion, since_restart)`.
async fn usage(server: &std::sync::Arc<ServerState>) -> (u64, u64, bool) {
    let (status, body) = get_json(server, "/api/ai/stats").await;
    assert_eq!(status, StatusCode::OK);
    (
        body["prompt"].as_u64().expect("invite"),
        body["completion"].as_u64().expect("complétion"),
        body["since_restart"].as_bool().expect("portée"),
    )
}

/// Le compteur persistant est écrit par la route : un redémarrage ne perd pas la
/// trace de ce qui a été consommé.
#[tokio::test]
async fn le_compteur_d_usage_est_recopie_dans_server_db() {
    let (_dir, server) = server_state().await;
    let (status, _) = get_json(&server, "/api/ai/stats").await;
    assert_eq!(status, StatusCode::OK);
    let stored = server
        .db
        .ai_stat("llm_usage")
        .expect("lecture")
        .expect("compteur persisté");
    assert!(stored.contains("\"prompt\""));
}
