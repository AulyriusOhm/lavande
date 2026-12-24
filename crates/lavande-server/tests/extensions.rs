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
    let activate = |origin: &str| {
        Request::put("/api/extensions/umbra")
            .header(header::COOKIE, format!("{SESSION_COOKIE}=test-session"))
            .header(header::ORIGIN, origin)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"apiVersion":1,"capabilities":["credentials","network","remote_write"],"enabled":true})
                    .to_string(),
            ))
            .unwrap()
    };
    let status = || {
        Request::post("/api/extensions/umbra/actions")
            .header(header::AUTHORIZATION, "Bearer lvd_test")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                json!({"apiVersion":1,"request":{"action":"status"}}).to_string(),
            ))
            .unwrap()
    };
    for (request, expected) in [
        (activate("https://other.invalid"), StatusCode::FORBIDDEN),
        (status(), StatusCode::FORBIDDEN),
        (activate(&state.public_url), StatusCode::OK),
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
