//! Échange d'un code d'appairage : la fenêtre anti-force-brute est propre à
//! chaque IP et se remet à zéro après un échange réussi.

mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tower::ServiceExt;

use lavande_server::auth;
use lavande_server::db::now_seconds;

fn sha256_hex(value: &str) -> String {
    Sha256::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

async fn redeem(app: &Router, code: &str, ip: &str) -> (StatusCode, Value) {
    let response = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/auth/pairing/redeem")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-forwarded-for", ip)
                .body(Body::from(
                    json!({ "code": code, "name": "PC", "kind": "pc" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .unwrap();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, body)
}

#[tokio::test]
async fn l_appairage_limite_par_ip_et_se_reinitialise_apres_succes() {
    let (_dir, state) = common::server_state().await;
    let app = auth::router().with_state(Arc::clone(&state));

    for _ in 0..10 {
        let (status, _) = redeem(&app, "ZZZZZZ", "198.51.100.1").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
    let (status, body) = redeem(&app, "ZZZZZZ", "198.51.100.1").await;
    assert_eq!(status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(body["kind"], "auth");
    let (status, _) = redeem(&app, "ZZZZZZ", "198.51.100.2").await;
    assert_eq!(
        status,
        StatusCode::BAD_REQUEST,
        "une autre IP n'est pas bloquée"
    );

    for _ in 0..9 {
        let (status, _) = redeem(&app, "ZZZZZZ", "198.51.100.3").await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
    let now = now_seconds();
    state
        .db
        .insert_pairing_code(&sha256_hex("ABC234"), now, now + 180)
        .expect("code d'appairage");
    let (status, body) = redeem(&app, "abc234", "198.51.100.3").await;
    assert_eq!(status, StatusCode::OK);
    assert!(body["device_token"]
        .as_str()
        .expect("jeton")
        .starts_with("lvd_"));
    for _ in 0..2 {
        let (status, _) = redeem(&app, "ZZZZZZ", "198.51.100.3").await;
        assert_eq!(
            status,
            StatusCode::BAD_REQUEST,
            "après un échange réussi, la fenêtre de l'IP repart de zéro"
        );
    }
}
