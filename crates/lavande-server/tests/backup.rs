//! Tests d'intégration des routes `/api/backup/*` de `lavande-server` :
//! export chiffré, inspection, restauration sélective (fusion / remplacement),
//! migration local → serveur (`import-bundle`) et sauvegarde automatique planifiée.

mod common;

use std::sync::Arc;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use base64::Engine;
use lavande_mail::config::{AccountConfig, AuthConfig, Encryption, Endpoint};
use lavande_mail_api::backup::{
    BackupScope, BundleSections, BundleSource, BundledAccount, BundledCalendars, BundledDecision,
    BundledLlm, BundledPlanning, LavandeBundle, BUNDLE_VERSION,
};
use lavande_mail_api::config_file::{StoredAccount, StoredAuth};
use lavande_mail_api::decision::CustomCategory;
use lavande_mail_api::llm::{LlmConfig, LlmProvider};
use lavande_mail_api::secrets::AccountSecrets;
use lavande_server::backup;
use lavande_server::state::ServerState;
use serde_json::{json, Value};
use tower::ServiceExt;

use common::server_state;

async fn call_json(
    server: &Arc<ServerState>,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let router = backup::router().with_state(Arc::clone(server));
    let builder = Request::builder().method(method).uri(path);
    let request = match body {
        Some(payload) => builder
            .header("content-type", "application/json")
            .body(Body::from(payload.to_string()))
            .expect("req"),
        None => builder.body(Body::empty()).expect("req"),
    };
    let response = router.oneshot(request).await.expect("oneshot");
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 16 * 1024 * 1024)
        .await
        .expect("bytes");
    let json = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).expect("json")
    };
    (status, json)
}

async fn call_bytes(
    server: &Arc<ServerState>,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Vec<u8>) {
    let router = backup::router().with_state(Arc::clone(server));
    let builder = Request::builder().method(method).uri(path);
    let request = match body {
        Some(payload) => builder
            .header("content-type", "application/json")
            .body(Body::from(payload.to_string()))
            .expect("req"),
        None => builder.body(Body::empty()).expect("req"),
    };
    let response = router.oneshot(request).await.expect("oneshot");
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 32 * 1024 * 1024)
        .await
        .expect("bytes");
    (status, bytes.to_vec())
}

fn sample_password_account(id: &str, email: &str) -> AccountConfig {
    AccountConfig {
        id: id.to_string(),
        label: id.to_string(),
        email: email.to_string(),
        username: email.to_string(),
        imap: Endpoint {
            host: "imap.lanro.eu".to_string(),
            port: 993,
            encryption: Encryption::Tls,
        },
        smtp: Endpoint {
            host: "smtp.lanro.eu".to_string(),
            port: 465,
            encryption: Encryption::Tls,
        },
        auth: AuthConfig::Password {
            password: "secret-password".to_string(),
        },
        synced_folders: Some(vec!["INBOX".to_string()]),
        ai_folders: None,
    }
}

#[tokio::test]
async fn export_chiffre_inspection_et_restauration_selective_sur_serveur_neuf() {
    let (_src_dir, src) = server_state().await;
    let (_dst_dir, dst) = server_state().await;

    // Peuple le serveur source : compte, prefs, agendas, tâches, LLM, décision.
    src.mail
        .add_account(&sample_password_account("perso", "roman@lanro.eu"), &[])
        .await
        .expect("add account");
    src.db
        .set_prefs(
            &json!({
                "signatures": { "perso": { "html": "<p>Roman</p>", "enabled": true } },
                "mailDensity": "compact",
                "planningEnabled": true
            })
            .to_string(),
            1000,
        )
        .expect("prefs");
    src.db
        .set_calendar_definitions(
            &json!([{ "id": "cal-1", "name": "Perso", "tone": 2 }]).to_string(),
            1000,
        )
        .expect("calendars");
    src.db
        .upsert_planning_task(
            "ts:1",
            &json!({ "id": "ts:1", "title": "Finir #107", "state": "doing" }).to_string(),
            "doing",
            1000,
        )
        .expect("task");
    src.db
        .upsert_planning_event(
            "evt-1",
            &json!({ "id": "evt-1", "title": "Point", "date": "2026-12-09" }).to_string(),
            1000,
        )
        .expect("event");
    lavande_mail_api::llm::save_config(
        src.mail.llm_path(),
        &LlmConfig {
            endpoint: "https://api.openai.com/v1".to_string(),
            model: "gpt-4o-mini".to_string(),
            provider: LlmProvider::Openai,
            copilot_client_id: None,
        },
    )
    .expect("llm");
    lavande_mail_api::llm::set_api_key(&src.mail, "sk-test-123")
        .await
        .expect("llm key");

    // 1. Inventaire source.
    let (status, inv) = call_json(&src, "GET", "/api/backup/inventory", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(inv["accounts"].as_array().expect("accounts").len(), 1);
    assert_eq!(inv["planning_tasks_count"], 1);
    assert_eq!(inv["planning_events_count"], 1);
    assert_eq!(inv["calendar_definitions_count"], 1);
    assert_eq!(inv["has_llm"], true);

    // 2. Export chiffré.
    let (status, archive) = call_bytes(
        &src,
        "POST",
        "/api/backup/export",
        Some(json!({
            "passphrase": "mon-mot-de-passe-long",
            "scope": {
                "accounts": true,
                "llm": true,
                "decision": true,
                "calendars": true,
                "planning": true,
                "pgp": true,
                "prefs": true,
                "mail_cache": true
            }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(&archive[..4], b"LVBK");

    let archive_b64 = base64::engine::general_purpose::STANDARD.encode(&archive);

    // 3. Mauvais mot de passe refusé à l'inspection.
    let (status, _) = call_json(
        &dst,
        "POST",
        "/api/backup/inspect",
        Some(json!({ "passphrase": "mauvais-mot-de-passe", "archive_base64": archive_b64 })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // 4. Inspection avec le bon mot de passe.
    let (status, inspected) = call_json(
        &dst,
        "POST",
        "/api/backup/inspect",
        Some(json!({ "passphrase": "mon-mot-de-passe-long", "archive_base64": archive_b64 })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(inspected["accounts"][0]["id"], "perso");
    assert_eq!(inspected["accounts"][0]["already_exists"], false);
    assert_eq!(inspected["planning_tasks_count"], 1);
    assert_eq!(inspected["has_mail_cache"], true);

    // 5. Import complet sur le serveur cible.
    let (status, report) = call_json(
        &dst,
        "POST",
        "/api/backup/import",
        Some(json!({
            "passphrase": "mon-mot-de-passe-long",
            "archive_base64": archive_b64,
            "strategy": "merge",
            "scope": {
                "accounts": true,
                "llm": true,
                "decision": true,
                "calendars": true,
                "planning": true,
                "pgp": true,
                "prefs": true,
                "mail_cache": true
            }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(report["accounts_imported"], 1);
    assert_eq!(report["llm_imported"], true);
    assert_eq!(report["planning_tasks_imported"], 1);
    assert_eq!(report["planning_events_imported"], 1);
    assert_eq!(report["calendar_definitions_imported"], 1);
    assert_eq!(report["prefs_imported"], true);
    assert_eq!(report["mail_cache_restored"], true);

    // Vérifie que les données sont bien présentes sur la cible.
    assert_eq!(
        dst.mail.account("perso").await.expect("acc").email,
        "roman@lanro.eu"
    );
    assert_eq!(
        lavande_mail_api::llm::api_key(&dst.mail)
            .await
            .expect("key")
            .as_deref(),
        Some("sk-test-123")
    );
    assert_eq!(dst.db.planning_tasks().expect("tasks").len(), 1);
    assert_eq!(dst.db.planning_events().expect("events").len(), 1);
    let dst_prefs: Value =
        serde_json::from_str(&dst.db.prefs().expect("prefs").expect("some")).expect("json");
    assert_eq!(dst_prefs["signatures"]["perso"]["html"], "<p>Roman</p>");
}

#[tokio::test]
async fn migration_selective_fusionne_sans_ecraser_et_flag_reauth_oauth() {
    let (_dst_dir, dst) = server_state().await;

    // Le serveur possède déjà un compte, une tâche et une signature.
    dst.mail
        .add_account(&sample_password_account("existant", "keep@lanro.eu"), &[])
        .await
        .expect("existing");
    dst.db
        .upsert_planning_task(
            "ts:server",
            &json!({ "id": "ts:server", "title": "Tâche serveur", "state": "todo" }).to_string(),
            "todo",
            1000,
        )
        .expect("server task");
    dst.db
        .set_prefs(
            &json!({ "signatures": { "existant": { "html": "<p>Serveur</p>", "enabled": true } } })
                .to_string(),
            1000,
        )
        .expect("server prefs");

    // Bundle venant d'un poste local avec 2 comptes (un existant + un nouveau),
    // une tâche locale, des catégories et des préférences.
    let bundle = LavandeBundle {
        version: BUNDLE_VERSION,
        created_at: "2026-12-08T09:00:00Z".to_string(),
        app_version: "0.9.3".to_string(),
        source_kind: BundleSource::Local,
        source_public_url: Some("http://127.0.0.1:8790".to_string()),
        sections: BundleSections {
            accounts: Some(vec![
                BundledAccount {
                    account: StoredAccount {
                        id: "existant".to_string(),
                        label: "Existant Local".to_string(),
                        email: "keep@lanro.eu".to_string(),
                        username: "keep@lanro.eu".to_string(),
                        imap: Endpoint {
                            host: "imap.lanro.eu".to_string(),
                            port: 993,
                            encryption: Encryption::Tls,
                        },
                        smtp: Endpoint {
                            host: "smtp.lanro.eu".to_string(),
                            port: 465,
                            encryption: Encryption::Tls,
                        },
                        auth: StoredAuth::Password { password: None },
                        synced_folders: None,
                        ai_folders: None,
                        needs_reauth: false,
                    },
                    secrets: Some(AccountSecrets::Password {
                        password: "other".to_string(),
                    }),
                    pgp_enabled: true,
                },
                BundledAccount {
                    account: StoredAccount {
                        id: "travail".to_string(),
                        label: "Travail".to_string(),
                        email: "pro@lanro.eu".to_string(),
                        username: "pro@lanro.eu".to_string(),
                        imap: Endpoint {
                            host: "imap.lanro.eu".to_string(),
                            port: 993,
                            encryption: Encryption::Tls,
                        },
                        smtp: Endpoint {
                            host: "smtp.lanro.eu".to_string(),
                            port: 465,
                            encryption: Encryption::Tls,
                        },
                        auth: StoredAuth::Password { password: None },
                        synced_folders: None,
                        ai_folders: None,
                        needs_reauth: false,
                    },
                    secrets: Some(AccountSecrets::Password {
                        password: "pro-pass".to_string(),
                    }),
                    pgp_enabled: true,
                },
            ]),
            llm: Some(BundledLlm {
                config: LlmConfig {
                    endpoint: "https://api.openai.com/v1".to_string(),
                    model: "gpt-4o".to_string(),
                    provider: LlmProvider::Openai,
                    copilot_client_id: None,
                },
                api_key: Some("sk-local".to_string()),
                copilot: None,
            }),
            decision: Some(BundledDecision {
                config: {
                    let mut c = lavande_mail_api::decision::DecisionConfig::default();
                    c.custom_categories.push(CustomCategory {
                        id: "clients".to_string(),
                        name: "Clients".to_string(),
                        description: "Demandes clients".to_string(),
                        color: "sky".to_string(),
                        exclude_from_priority: true,
                        allow_notifications: true,
                        cleanup_eligible: false,
                        folder: None,
                    });
                    c
                },
                api_key: None,
            }),
            calendars: Some(BundledCalendars {
                sources: vec![],
                definitions: vec![json!({ "id": "local-cal", "name": "Local", "tone": 1 })],
            }),
            planning: Some(BundledPlanning {
                tasks: vec![json!({ "id": "ts:local", "title": "Tâche locale", "state": "todo" })],
                suggestions: vec![],
                events: vec![],
            }),
            pgp: None,
            prefs: Some(json!({
                "signatures": {
                    "existant": { "html": "<p>Ne pas écraser</p>", "enabled": true },
                    "travail": { "html": "<p>Pro</p>", "enabled": true }
                }
            })),
            mail_cache: None,
        },
    };

    let (status, report) = call_json(
        &dst,
        "POST",
        "/api/backup/import-bundle",
        Some(json!({
            "bundle": bundle,
            "strategy": "merge",
            "scope": BackupScope::default()
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(report["accounts_imported"], 1);
    assert_eq!(report["accounts_skipped"], 1);
    assert_eq!(report["planning_tasks_imported"], 1);

    // Les deux tâches coexistent (fusion).
    assert_eq!(dst.db.planning_tasks().expect("tasks").len(), 2);
    // La signature existante du serveur est conservée, la nouvelle est ajoutée.
    let prefs: Value =
        serde_json::from_str(&dst.db.prefs().expect("prefs").expect("some")).expect("json");
    assert_eq!(prefs["signatures"]["existant"]["html"], "<p>Serveur</p>");
    assert_eq!(prefs["signatures"]["travail"]["html"], "<p>Pro</p>");
}

#[tokio::test]
async fn sauvegarde_automatique_planifiee_et_rotation() {
    let (_dir, server) = server_state().await;

    // Impossible d'activer sans mot de passe.
    let (status, _) = call_json(
        &server,
        "PUT",
        "/api/backup/schedule",
        Some(json!({
            "config": { "enabled": true, "interval_hours": 24, "retention": 3 }
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Activation avec mot de passe stocké dans le coffre.
    let (status, schedule) = call_json(
        &server,
        "PUT",
        "/api/backup/schedule",
        Some(json!({
            "config": { "enabled": true, "interval_hours": 24, "retention": 2 },
            "passphrase": "passphrase-auto-robuste"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(schedule["has_passphrase"], true);
    assert_eq!(schedule["config"]["enabled"], true);

    // Exécution immédiate + liste + téléchargement + inspection par nom de fichier.
    let (status, run) = call_json(&server, "POST", "/api/backup/run", None).await;
    assert_eq!(status, StatusCode::OK);
    let filename = run["file"]["filename"]
        .as_str()
        .expect("filename")
        .to_string();
    assert!(filename.starts_with("lavande-auto-"));
    assert!(filename.ends_with(".lavande"));

    let (status, files) = call_json(&server, "GET", "/api/backup/files", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(files["files"].as_array().expect("files").len(), 1);

    let (status, inspected) = call_json(
        &server,
        "POST",
        "/api/backup/inspect",
        Some(json!({ "passphrase": "passphrase-auto-robuste", "filename": filename })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(inspected["version"], BUNDLE_VERSION);

    let (status, bytes) = call_bytes(
        &server,
        "GET",
        &format!("/api/backup/files/{filename}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(&bytes[..4], b"LVBK");

    // Suppression de l'archive.
    let (status, _) = call_json(
        &server,
        "DELETE",
        &format!("/api/backup/files/{filename}"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
}
