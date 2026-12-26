mod common;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::middleware::from_fn_with_state;
use lavande_mail_api::api_routes;
use lavande_server::auth::{require_session_or_token, SESSION_COOKIE};
use lavande_server::db::now_seconds;
use serde_json::json;
use sha2::{Digest, Sha256};
use tower::ServiceExt;

#[tokio::test]
async fn webmail_and_device_share_activation_with_auth_and_csrf() {
    let (_dir, state) = common::server_state().await;
    let app = api_routes(state.mail.clone())
        .layer(from_fn_with_state(state.clone(), require_session_or_token));
    let now = now_seconds();
    let hash = |token: &str| format!("{:x}", Sha256::digest(token));
    state
        .db
        .insert_session(
            &hash("test-session"),
            "user",
            "user@example.org",
            now,
            now + 60,
        )
        .unwrap();
    state
        .db
        .insert_device("device", "Téléphone", "android", &hash("lvd_test"), now)
        .unwrap();
    let catalog = Request::get("/api/extensions/store")
        .header(header::AUTHORIZATION, "Bearer lvd_test")
        .body(Body::empty())
        .unwrap();
    let body = app.clone().oneshot(catalog).await.unwrap().into_body();
    let catalog: serde_json::Value =
        serde_json::from_slice(&axum::body::to_bytes(body, 65536).await.unwrap()).unwrap();
    let umbra = catalog["available"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["manifest"]["id"] == "umbra")
        .unwrap();
    let digest = &umbra["sha256"];
    let manage = |origin: &str, action: &str| {
        Request::post("/api/extensions/store")
            .header(header::COOKIE, format!("{SESSION_COOKIE}=test-session"))
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                if action == "install" {
                    json!({"action":action,"id":"umbra","sha256":digest,"sourceId":"official"})
                } else {
                    json!({"action":action,"id":"umbra","sha256":digest,"permissions":umbra["manifest"]["permissions"],"enabled":true})
                }.to_string(),
            ))
            .unwrap()
    };
    let status = || {
        Request::post("/api/extensions/store/umbra/actions")
            .header(header::AUTHORIZATION, "Bearer lvd_test")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"sha256":digest,"request":{"action":"status"}}).to_string(),
            ))
            .unwrap()
    };
    for (request, expected) in [
        (
            manage("https://other.invalid", "install"),
            StatusCode::FORBIDDEN,
        ),
        (manage(&state.public_url, "install"), StatusCode::OK),
        (
            manage("https://other.invalid", "enable"),
            StatusCode::FORBIDDEN,
        ),
        (status(), StatusCode::FORBIDDEN),
        (manage(&state.public_url, "enable"), StatusCode::OK),
        (status(), StatusCode::OK),
    ] {
        assert_eq!(
            app.clone().oneshot(request).await.unwrap().status(),
            expected
        );
    }
    state.db.revoke_device("device", now).unwrap();
    assert_eq!(
        app.oneshot(status()).await.unwrap().status(),
        StatusCode::UNAUTHORIZED
    );
}
