mod store;
mod umbra;

use super::*;
use crate::secrets::SecretBackend;
use axum::body::{to_bytes, Body};
use axum::http::Request;
use lavande_mail::tls::TlsOptions;
use serde_json::json;
use tower::ServiceExt;

const TEST: Manifest = Manifest {
    id: "first",
    name: "Test",
    api_version: 1,
    capabilities: &[Capability::Settings, Capability::Credentials],
};

fn fixture(manifest: Manifest) -> Module {
    Module::new(manifest, |context, save: bool| async move {
        if save {
            context.save_settings(&42)?;
            context
                .prepare("https://example.org", "token-private".into())?
                .save()
                .await?;
        }
        Ok(json!([
            context.settings::<u32>()?,
            context.connection().await?.is_some()
        ]))
    })
}

#[test]
fn rejects_invalid_manifests() {
    for id in ["", "../a", "ABC", "0test", "x/y", "foo.bar"] {
        assert!(registry(vec![fixture(Manifest { id, ..TEST })]).is_err());
    }
    assert!(registry(vec![fixture(TEST), fixture(TEST)]).is_err());
    assert!(registry(vec![fixture(Manifest {
        api_version: 2,
        ..TEST
    })])
    .is_err());
    assert!(registry(vec![fixture(Manifest {
        capabilities: &[Capability::Network, Capability::Network],
        ..TEST
    })])
    .is_err());
    registry(modules()).expect("registre embarqué valide");
}

async fn call(
    router: &Router,
    method: &str,
    path: &str,
    input: Value,
    status: StatusCode,
) -> Value {
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method(method)
                .uri(format!("/api/extensions{path}"))
                .header("content-type", "application/json")
                .body(Body::from(input.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), status);
    let bytes = to_bytes(response.into_body(), 65536).await.unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("token-private"));
    serde_json::from_slice(&bytes).unwrap()
}

#[cfg(debug_assertions)]
#[tokio::test]
async fn greeting_works_without_a_provider() {
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(
        AppState::open_with(
            dir.path(),
            TlsOptions::default(),
            Default::default(),
            SecretBackend::File,
        )
        .await
        .unwrap(),
    );
    let build = || {
        routes(registry(vec![super::super::greeting::module()]).unwrap()).with_state(state.clone())
    };
    let app = build();
    call(
        &app,
        "PUT",
        "/greeting",
        json!({"apiVersion":1,"enabled":true,"capabilities":["settings"]}),
        StatusCode::OK,
    )
    .await;
    let greet = json!({"apiVersion":1,"request":{"action":"greet","name":" Léa "}});
    let saved = call(&app, "POST", "/greeting/actions", greet, StatusCode::OK).await;
    assert_eq!(saved["message"], "Bonjour Léa !");
    let read = json!({"apiVersion":1,"request":{"action":"read"}});
    assert_eq!(
        call(&build(), "POST", "/greeting/actions", read, StatusCode::OK).await,
        saved
    );
}

#[tokio::test]
async fn isolated_consent_settings_and_credentials() {
    use StatusCode as S;
    let dir = tempfile::tempdir().unwrap();
    let state = Arc::new(
        AppState::open_with(
            dir.path(),
            TlsOptions::default(),
            Default::default(),
            SecretBackend::File,
        )
        .await
        .unwrap(),
    );
    let build = || {
        routes(
            registry(vec![
                fixture(TEST),
                fixture(Manifest {
                    id: "second",
                    ..TEST
                }),
                fixture(Manifest {
                    id: "restricted",
                    capabilities: &[],
                    ..TEST
                }),
            ])
            .unwrap(),
        )
        .with_state(state.clone())
    };
    let router = build();
    call(
        &crate::app(state.clone()),
        "GET",
        "",
        Value::Null,
        S::UNAUTHORIZED,
    )
    .await;
    let catalog = call(&router, "GET", "", Value::Null, S::OK).await;
    assert_eq!(catalog[0]["enabled"], false);
    let action = json!({"apiVersion":1, "request":true});
    let read = json!({"apiVersion":1, "request":false});
    let mut consent =
        json!({"apiVersion":1,"enabled":true,"capabilities":["settings","credentials"]});
    let minimal = json!({"apiVersion":1,"enabled":true,"capabilities":[]});
    call(
        &router,
        "POST",
        "/first/actions",
        action.clone(),
        S::FORBIDDEN,
    )
    .await;
    call(&router, "PUT", "/unknown", consent.clone(), S::NOT_FOUND).await;
    call(
        &router,
        "PUT",
        "/first",
        json!({"apiVersion":1,"enabled":true,"capabilities":["settings","credentials","network"]}),
        S::CONFLICT,
    )
    .await;
    call(
        &router,
        "POST",
        "/first/actions",
        json!({"apiVersion":1,"request": "a".repeat(17_000)}),
        S::BAD_REQUEST,
    )
    .await;
    call(&router, "PUT", "/first", minimal.clone(), S::CONFLICT).await;
    call(&router, "PUT", "/restricted", minimal, S::OK).await;
    call(
        &router,
        "POST",
        "/restricted/actions",
        read.clone(),
        S::FORBIDDEN,
    )
    .await;
    for path in ["/first", "/second"] {
        call(&router, "PUT", path, consent.clone(), S::OK).await;
    }
    call(
        &router,
        "POST",
        "/first/actions",
        json!({"apiVersion":2,"request":false}),
        S::CONFLICT,
    )
    .await;
    call(
        &router,
        "POST",
        "/first/actions",
        json!({"apiVersion":1,"request":"token-private"}),
        S::BAD_REQUEST,
    )
    .await;
    call(&router, "POST", "/first/actions", action, S::OK).await;
    assert_eq!(
        call(&build(), "POST", "/first/actions", read.clone(), S::OK).await,
        json!([42, true])
    );
    assert_eq!(
        call(&router, "POST", "/second/actions", read.clone(), S::OK).await,
        json!([null, false])
    );
    let changed = routes(
        registry(vec![fixture(Manifest {
            capabilities: &[
                Capability::Settings,
                Capability::Credentials,
                Capability::Network,
            ],
            ..TEST
        })])
        .unwrap(),
    )
    .with_state(state.clone());
    call(
        &changed,
        "POST",
        "/first/actions",
        read.clone(),
        S::FORBIDDEN,
    )
    .await;
    consent["enabled"] = json!(false);
    call(&router, "PUT", "/first", consent, S::OK).await;
    call(&router, "POST", "/first/actions", read, S::FORBIDDEN).await;
}
