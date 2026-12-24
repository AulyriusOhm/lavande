use super::*;
use axum::http::{HeaderMap, StatusCode as S};
use axum::routing::delete;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[derive(Default)]
struct Provider {
    calls: AtomicUsize,
    active: AtomicBool,
}

async fn mock(info_status: S) -> (String, Arc<Provider>) {
    let state = Arc::new(Provider::default());
    let app = Router::new()
        .route("/api/v1/umbra/info", get(move |State(state): State<Arc<Provider>>, headers: HeaderMap| async move {
            state.calls.fetch_add(1, Ordering::SeqCst);
            let status = if headers["authorization"] == "Bearer token-private" { info_status } else { S::UNAUTHORIZED };
            (status, [("location", "/api/v1/aliases")], Json(json!({"capabilities":{"llm_filter":true}, "secret":"token-private"})))
        }))
        .route("/api/v1/aliases", get(|State(state): State<Arc<Provider>>, headers: HeaderMap| async move {
            state.calls.fetch_add(1, Ordering::SeqCst);
            assert_eq!(headers["authorization"], "Bearer token-private");
            Json(json!({"data":[{"id":"al_1","email":"shop@example.org","active":state.active.load(Ordering::SeqCst),"llm_filter":{"prompt":"token-private"}}],"meta":{"last_page":2}}))
        }))
        .route("/api/v1/active-aliases", post(|State(state): State<Arc<Provider>>, Json(input): Json<Value>| async move {
            assert_eq!(input, json!({"id":"al_1"}));
            state.active.store(true,Ordering::SeqCst);
            S::CREATED
        }))
        .route("/api/v1/active-aliases/al_1", delete(|State(state): State<Arc<Provider>>| async move {
            state.active.store(false,Ordering::SeqCst);
            S::NO_CONTENT
        }))
        .with_state(state.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (url, state)
}

async fn app() -> (tempfile::TempDir, Router) {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::open_with(
        dir.path(),
        TlsOptions::default(),
        Default::default(),
        SecretBackend::File,
    )
    .await
    .unwrap();
    let router = crate::extensions::router().with_state(Arc::new(state));
    call(
        &router,
        "POST",
        "/store",
        json!({"action":"install","id":"umbra","sourceId":"official","sha256":digest()}),
        S::OK,
    )
    .await;
    (dir, router)
}

fn digest() -> String {
    let bundle: Value = serde_json::from_str(include_str!("../../store/official.json")).unwrap();
    crate::extensions::package::sha256(bundle["packages"]["umbra"].as_str().unwrap().as_bytes())
}

async fn enable(app: &Router, enabled: bool) {
    call(
        app,
        "POST",
        "/store",
        json!({"action":"enable","id":"umbra","sha256":digest(),"permissions":["credentials","network","remote_write"],"enabled":enabled}),
        S::OK,
    )
    .await;
}

async fn action(app: &Router, request: Value, status: S) -> Value {
    call(
        app,
        "POST",
        "/store/umbra/actions",
        json!({"sha256":digest(),"request":request}),
        status,
    )
    .await
}

#[tokio::test]
async fn umbra_and_addy_round_trip_with_explicit_actions() {
    for (status, provider) in [(S::OK, "Umbra"), (S::NOT_FOUND, "Addy.io")] {
        let (_dir, app) = app().await;
        let (url, remote) = mock(status).await;
        let connect = json!({"action":"connect","url":url,"token":"token-private"});
        action(&app, connect.clone(), S::FORBIDDEN).await;
        enable(&app, true).await;
        let check = json!({"action":"status"});
        assert_eq!(
            action(&app, check.clone(), S::OK).await["destination"],
            Value::Null
        );
        assert_eq!(remote.calls.load(Ordering::SeqCst), 0);
        let list = action(&app, connect, S::OK).await;
        let binding = &list["binding"];
        assert!(binding.is_string());
        assert_eq!(list["provider"], provider);
        assert_eq!(list["capabilities"]["llm_filter"], status == S::OK);
        assert_eq!(list["aliases"][0]["active"], false);
        assert_eq!(list["more"], true);
        assert_eq!(action(&app, check.clone(), S::OK).await["destination"], url);
        action(
            &app,
            json!({"action":"list","binding":"other","page":1}),
            S::CONFLICT,
        )
        .await;
        action(
            &app,
            json!({"action":"set_active","binding":binding,"id":"../aliases","active":true}),
            S::BAD_REQUEST,
        )
        .await;
        assert_eq!(remote.calls.load(Ordering::SeqCst), 2);
        for active in [true, false] {
            action(
                &app,
                json!({"action":"set_active","binding":binding,"id":"al_1","active":active}),
                S::OK,
            )
            .await;
            assert_eq!(remote.active.load(Ordering::SeqCst), active);
        }
        let read = json!({"action":"list","binding":binding,"page":2});
        assert_eq!(action(&app, read.clone(), S::OK).await["more"], false);
        enable(&app, false).await;
        action(&app, read, S::FORBIDDEN).await;
        enable(&app, true).await;
        assert_eq!(
            action(&app, check.clone(), S::OK).await["destination"],
            Value::Null
        );
        let reconnected = action(
            &app,
            json!({"action":"connect","url":url,"token":"token-private"}),
            S::OK,
        )
        .await;
        assert_ne!(&reconnected["binding"], binding);
        action(
            &app,
            json!({"action":"disconnect","binding":binding}),
            S::CONFLICT,
        )
        .await;
        action(
            &app,
            json!({"action":"set_active","binding":binding,"id":"al_1","active":true}),
            S::CONFLICT,
        )
        .await;
        assert!(!remote.active.load(Ordering::SeqCst));
        action(
            &app,
            json!({"action":"disconnect","binding":reconnected["binding"]}),
            S::OK,
        )
        .await;
        assert_eq!(action(&app, check, S::OK).await["destination"], Value::Null);
    }
}

#[tokio::test]
async fn refuses_redirects_errors_and_invalid_destinations_without_saving_tokens() {
    let (_dir, app) = app().await;
    enable(&app, true).await;
    let connect = |url: &str| json!({"action":"connect","url":url,"token":"token-private"});
    for url in [
        "http://example.org",
        "https://a:b@example.org",
        "https://example.org/api",
        "https://example.org/?token=test",
    ] {
        action(&app, connect(url), S::BAD_REQUEST).await;
    }
    for status in [
        S::TEMPORARY_REDIRECT,
        S::UNAUTHORIZED,
        S::INTERNAL_SERVER_ERROR,
    ] {
        let (url, remote) = mock(status).await;
        action(&app, connect(&url), S::BAD_GATEWAY).await;
        assert_eq!(remote.calls.load(Ordering::SeqCst), 1);
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    action(&app, connect(&url), S::BAD_GATEWAY).await;
    assert_eq!(
        action(&app, json!({"action":"status"}), S::OK).await["destination"],
        Value::Null
    );
}
