mod antispam;

use super::*;
use crate::extensions::package::sha256;
use axum::http::StatusCode as S;
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::rand::SystemRandom;
use ring::signature::{Ed25519KeyPair, KeyPair};
use std::sync::RwLock;

fn signer() -> Ed25519KeyPair {
    let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
    Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap()
}

fn signed(key: &Ed25519KeyPair, doc: Value) -> String {
    let bytes = doc.to_string();
    json!({"publicKey":STANDARD.encode(key.public_key().as_ref()), "payload":STANDARD.encode(&bytes),
        "signature":STANDARD.encode(key.sign(bytes.as_bytes()).as_ref())}).to_string()
}

fn manifest(id: &str, version: &str) -> Value {
    json!({"id":id,"name":"Essai","author":"Éditeur","sdk":2,"version":version,
        "category":"Texte","description":"Un modèle","permissions":[],
        "panel":{"kind":"template","label":"Texte","button":"OK","template":"Salut {input} !"}})
}

fn release(key: &Ed25519KeyPair, id: &str, version: &str) -> (String, String) {
    let doc = manifest(id, version);
    signed_release(key, &doc, &doc)
}

fn signed_release(key: &Ed25519KeyPair, offer: &Value, manifest: &Value) -> (String, String) {
    let file = signed(key, json!({"format":"lavande-ext/2","manifest":manifest}));
    let index = signed(
        key,
        json!({"format":"lavande-store/2","name":"Dépôt","packages":[
        {"manifest":offer,"sha256":sha256(file.as_bytes())}]}),
    );
    (index, file)
}

async fn setup() -> (tempfile::TempDir, Router) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::open_with(
        dir.path(),
        TlsOptions::default(),
        Default::default(),
        SecretBackend::File,
    )
    .await
    .unwrap();
    (dir, crate::extensions::router().with_state(Arc::new(state)))
}

async fn change(app: &Router, body: Value, status: S) -> Value {
    call(app, "POST", "/store", body, status).await
}

fn enable(sha: &str) -> Value {
    json!({"action":"enable","id":"essai","sha256":sha,"enabled":true,"permissions":[]})
}

async fn run(app: &Router, sha: &str, status: S) -> Value {
    call(
        app,
        "POST",
        "/store/essai/actions",
        json!({"sha256":sha,"request":{"action":"run","input":"Léa"}}),
        status,
    )
    .await
}

#[tokio::test]
async fn file_requires_same_key_upgrade_and_fresh_consent() {
    let (dir, app) = setup().await;
    let key = signer();
    let file = |key: &Ed25519KeyPair, version| {
        let (_, raw) = release(key, "essai", version);
        json!({"action":"install_file","file":raw,"sha256":sha256(raw.as_bytes()),"publicKey":STANDARD.encode(key.public_key().as_ref())})
    };
    let forbidden = release(&key, "umbra", "1.0.0").1;
    change(
        &app,
        json!({"action":"inspect_file","file":forbidden}),
        S::BAD_REQUEST,
    )
    .await;
    let first = file(&key, "1.0.0");
    let sha = first["sha256"].as_str().unwrap();
    let inspected = change(
        &app,
        json!({"action":"inspect_file","file":first["file"]}),
        S::OK,
    )
    .await;
    assert_eq!(inspected["sha256"], sha);
    run(&app, sha, S::CONFLICT).await;
    let mut stale = first.clone();
    stale["sha256"] = json!("0".repeat(64));
    change(&app, stale, S::CONFLICT).await;
    let state = change(&app, first.clone(), S::OK).await;
    assert_eq!(state["installed"][0], inspected);
    run(&app, sha, S::FORBIDDEN).await;
    let mut consent = enable(sha);
    consent["permissions"] = json!(["network"]);
    change(&app, consent, S::CONFLICT).await;
    change(&app, enable(sha), S::OK).await;
    assert_eq!(run(&app, sha, S::OK).await["output"], "Salut Léa !");
    change(&app, file(&signer(), "2.0.0"), S::CONFLICT).await;
    let newer = file(&key, "1.1.0");
    let next = newer["sha256"].as_str().unwrap();
    let state = change(&app, newer.clone(), S::OK).await;
    assert_eq!(state["installed"][0]["enabled"], false);
    assert_eq!(state["audit"][0]["event"], "update");
    change(&app, first.clone(), S::CONFLICT).await;
    change(&app, enable(sha), S::CONFLICT).await;
    run(&app, next, S::FORBIDDEN).await;
    change(&app, enable(next), S::OK).await;
    let path = dir.path().join("extension-store-v2.json");
    let mut disk: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert!(!disk.to_string().contains("Léa"));
    disk["installed"]["essai"]["envelope"] = first["file"].clone();
    std::fs::write(&path, disk.to_string()).unwrap();
    run(&app, next, S::CONFLICT).await;
    let state = change(
        &app,
        json!({"action":"uninstall","id":"essai","sha256":next}),
        S::OK,
    )
    .await;
    assert_eq!(state["installed"], json!([]));
}

#[tokio::test]
async fn repository_pins_origin_and_signer_and_revokes_removed_source() {
    let (_dir, app) = setup().await;
    for url in [
        "https://127.0.0.1/lavande-store.json",
        "https://example.org/../lavande-store.json",
        "https://example.org/lavande-store.json?jeton",
        "http://example.org/lavande-store.json",
        "https://user@example.org/lavande-store.json",
    ] {
        change(
            &app,
            json!({"action":"inspect_source","url":url}),
            S::BAD_REQUEST,
        )
        .await;
    }
    let key = signer();
    let legacy = manifest("essai", "1.0.0");
    let mut offer = legacy.clone();
    offer["mainTab"] = json!(false);
    let files = Arc::new(RwLock::new(signed_release(&key, &offer, &legacy)));
    let index = files.clone();
    let package = files.clone();
    let server = Router::new()
        .route(
            "/ext/lavande-store.json",
            get(move || async move { index.read().unwrap().0.clone() }),
        )
        .route(
            "/ext/packages/essai-1.0.0.lavande-ext",
            get(move || async move { package.read().unwrap().1.clone() }),
        )
        .route(
            "/redirect/lavande-store.json",
            get(|| async { axum::response::Redirect::temporary("/ext/lavande-store.json") }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
    change(
        &app,
        json!({"action":"inspect_source","url":format!("{base}/redirect/lavande-store.json")}),
        S::BAD_GATEWAY,
    )
    .await;
    let url = format!("{base}/ext/lavande-store.json");
    let source = change(&app, json!({"action":"inspect_source","url":url}), S::OK).await;
    let id = &source["id"];
    let add = json!({"action":"add_source","url":url,"publicKey":source["publicKey"]});
    let mut wrong = add.clone();
    wrong["publicKey"] = json!(STANDARD.encode([1; 32]));
    change(&app, wrong, S::BAD_REQUEST).await;
    change(&app, add.clone(), S::OK).await;
    change(&app, add, S::CONFLICT).await;
    let install =
        |digest: &str| json!({"action":"install","id":"essai","sourceId":id,"sha256":digest});
    let legacy_digest = sha256(files.read().unwrap().1.as_bytes());
    change(&app, install(&legacy_digest), S::CONFLICT).await;
    offer["mainTab"] = json!(true);
    *files.write().unwrap() = signed_release(&key, &offer, &offer);
    let state = change(&app, json!({"action":"refresh","sourceId":id}), S::OK).await;
    let available = state["available"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["sourceId"] == *id)
        .unwrap();
    assert_eq!(available["manifest"], offer);
    let digest = sha256(files.read().unwrap().1.as_bytes());
    let install = install(&digest);
    files.write().unwrap().1.push(' ');
    change(&app, install.clone(), S::BAD_REQUEST).await;
    files.write().unwrap().1.pop();
    change(&app, install, S::OK).await;
    let state = change(&app, enable(&digest), S::OK).await;
    assert_eq!(state["installed"][0]["manifest"], offer);
    run(&app, &digest, S::OK).await;
    *files.write().unwrap() = release(&signer(), "essai", "2.0.0");
    change(
        &app,
        json!({"action":"refresh","sourceId":id}),
        S::BAD_REQUEST,
    )
    .await;
    let result = change(&app, json!({"action":"remove_source","sourceId":id}), S::OK).await;
    assert_eq!(result["installed"][0]["enabled"], false);
    change(&app, enable(&digest), S::CONFLICT).await;
    run(&app, &digest, S::FORBIDDEN).await;
    change(
        &app,
        json!({"action":"remove_source","sourceId":"official"}),
        S::BAD_REQUEST,
    )
    .await;
}
