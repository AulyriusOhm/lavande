mod common;

use std::sync::Arc;

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use axum::Router;
use serde_json::{json, Value};
use tower::ServiceExt;

use lavande_server::auth::{self, require_session_or_token, totp};
use lavande_server::db::now_seconds;
use lavande_server::state::ServerState;

fn build_app(state: Arc<ServerState>) -> Router {
    auth::router().with_state(Arc::clone(&state)).merge(
        auth::local_api_router()
            .with_state(Arc::clone(&state))
            .layer(axum::middleware::from_fn_with_state(
                Arc::clone(&state),
                require_session_or_token,
            )),
    )
}

async fn json_body(response: axum::response::Response) -> Value {
    let bytes = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .expect("body");
    serde_json::from_slice(&bytes).expect("json")
}

fn extract_cookie(response: &axum::response::Response) -> String {
    let header_val = response
        .headers()
        .get(header::SET_COOKIE)
        .expect("Set-Cookie")
        .to_str()
        .expect("utf8");
    header_val
        .split(';')
        .next()
        .expect("cookie pair")
        .to_string()
}

fn current_totp_code(secret: &str) -> String {
    // Recalcule le code courant via le même algorithme que `totp::verify_code` en
    // testant la fenêtre courante.
    let now = now_seconds().max(0) as u64;
    let raw = totp::base32_decode(secret).expect("base32");
    use hmac::{Hmac, Mac};
    use sha1::Sha1;
    let mut mac = Hmac::<Sha1>::new_from_slice(&raw).expect("hmac");
    mac.update(&(now / 30).to_be_bytes());
    let digest = mac.finalize().into_bytes();
    let offset = (digest[19] & 0x0f) as usize;
    let bin = (((digest[offset] & 0x7f) as u32) << 24)
        | ((digest[offset + 1] as u32) << 16)
        | ((digest[offset + 2] as u32) << 8)
        | (digest[offset + 3] as u32);
    format!("{:06}", bin % 1_000_000)
}

#[tokio::test]
async fn cycle_complet_setup_login_totp_et_changement_mot_de_passe() {
    let (_dir, state) = common::server_state().await;
    let app = build_app(Arc::clone(&state));

    // 1. Serveur neuf : setup requis.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/auth/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let body = json_body(res).await;
    assert_eq!(body["setup_required"], true);
    assert_eq!(body["local_enabled"], false);
    assert_eq!(body["authenticated"], false);

    // 2. Setup refuse un mot de passe trop court.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/auth/setup")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "alice@exemple.fr", "password": "court" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // 3. Setup valide → 201 + cookie session.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/auth/setup")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "alice@exemple.fr", "password": "mot-de-passe-solide-2026" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let session_cookie = extract_cookie(&res);
    assert!(session_cookie.starts_with("lavande_session="));

    // 4. Un second setup est refusé en 409.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/auth/setup")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "eve@exemple.fr", "password": "autre-mot-de-passe-solide" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CONFLICT);

    // 5. Status avec le cookie → authenticated: true.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/auth/status")
                .header(header::COOKIE, &session_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let body = json_body(res).await;
    assert_eq!(body["authenticated"], true);
    assert_eq!(body["setup_required"], false);
    assert_eq!(body["local_enabled"], true);
    assert_eq!(body["email"], "alice@exemple.fr");

    // 6. Configuration TOTP (setup + enable).
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/server/auth/totp/setup")
                .header(header::COOKIE, &session_cookie)
                .header(header::ORIGIN, "https://lavande.test")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let totp_setup = json_body(res).await;
    let secret = totp_setup["secret"].as_str().expect("secret").to_string();
    assert!(totp_setup["otpauth_uri"]
        .as_str()
        .unwrap()
        .starts_with("otpauth://totp/Lavande:"));

    // Mauvais code refusé
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/server/auth/totp/enable")
                .header(header::COOKIE, &session_cookie)
                .header(header::ORIGIN, "https://lavande.test")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "code": "000000" }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::BAD_REQUEST);

    // Bon code accepté
    let code = current_totp_code(&secret);
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/server/auth/totp/enable")
                .header(header::COOKIE, &session_cookie)
                .header(header::ORIGIN, "https://lavande.test")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(json!({ "code": code }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);

    // 7. Connexion sans code TOTP → 401 kind=totp_required.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/auth/local/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "password": "mot-de-passe-solide-2026" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::UNAUTHORIZED);
    let body = json_body(res).await;
    assert_eq!(body["kind"], "totp_required");

    // 8. Connexion avec mot de passe + code TOTP valide → 200.
    let code = current_totp_code(&secret);
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/auth/local/login")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "password": "mot-de-passe-solide-2026", "totp_code": code })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let second_cookie = extract_cookie(&res);

    // 9. Changement de mot de passe → révoque l'autre session.
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/server/auth/password")
                .header(header::COOKIE, &session_cookie)
                .header(header::ORIGIN, "https://lavande.test")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({
                        "current_password": "mot-de-passe-solide-2026",
                        "new_password": "nouveau-mot-de-passe-2026"
                    })
                    .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::NO_CONTENT);

    // La deuxième session a été révoquée
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/auth/status")
                .header(header::COOKIE, &second_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(json_body(res).await["authenticated"], false);

    // 10. Désactivation TOTP
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/server/auth/totp/disable")
                .header(header::COOKIE, &session_cookie)
                .header(header::ORIGIN, "https://lavande.test")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "password": "nouveau-mot-de-passe-2026" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    assert_eq!(json_body(res).await["totp_enabled"], false);
}

async fn post_sensitive(
    app: &Router,
    uri: &str,
    cookie: &str,
    body: Value,
    ip: &str,
) -> StatusCode {
    app.clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::COOKIE, cookie)
                .header(header::ORIGIN, "https://lavande.test")
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-forwarded-for", ip)
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await
        .unwrap()
        .status()
}

/// Le mot de passe maître est protégé partout : changement de mot de passe et
/// désactivation TOTP partagent la fenêtre glissante de la connexion, par IP.
#[tokio::test]
async fn les_operations_sensibles_suivent_la_fenetre_par_ip() {
    let (_dir, state) = common::server_state().await;
    let app = build_app(Arc::clone(&state));
    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/auth/setup")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    json!({ "email": "alice@exemple.fr", "password": "mot-de-passe-solide-2026" })
                        .to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::CREATED);
    let cookie = extract_cookie(&res);

    let wrong = json!({
        "current_password": "mauvais-mot-de-passe",
        "new_password": "nouveau-mot-de-passe-2026",
    });
    for _ in 0..8 {
        assert_eq!(
            post_sensitive(
                &app,
                "/api/server/auth/password",
                &cookie,
                wrong.clone(),
                "203.0.113.5"
            )
            .await,
            StatusCode::UNAUTHORIZED
        );
    }
    let good = json!({
        "current_password": "mot-de-passe-solide-2026",
        "new_password": "nouveau-mot-de-passe-2026",
    });
    assert_eq!(
        post_sensitive(
            &app,
            "/api/server/auth/password",
            &cookie,
            good,
            "203.0.113.5"
        )
        .await,
        StatusCode::TOO_MANY_REQUESTS
    );
    assert_eq!(
        post_sensitive(
            &app,
            "/api/server/auth/password",
            &cookie,
            wrong.clone(),
            "203.0.113.6"
        )
        .await,
        StatusCode::UNAUTHORIZED,
        "une autre IP n'est pas bloquée"
    );

    let wrong_totp = json!({ "password": "mauvais-mot-de-passe" });
    for _ in 0..8 {
        assert_eq!(
            post_sensitive(
                &app,
                "/api/server/auth/totp/disable",
                &cookie,
                wrong_totp.clone(),
                "203.0.113.7"
            )
            .await,
            StatusCode::UNAUTHORIZED
        );
    }
    assert_eq!(
        post_sensitive(
            &app,
            "/api/server/auth/totp/disable",
            &cookie,
            json!({ "password": "mot-de-passe-solide-2026" }),
            "203.0.113.7"
        )
        .await,
        StatusCode::TOO_MANY_REQUESTS
    );
}
