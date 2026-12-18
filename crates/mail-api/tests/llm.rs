//! `/api/ai/llm*` et `/api/ai/chat` côté serveur : config du fournisseur LLM
//! (clé au coffre, jamais renvoyée), probe, liste de modèles et chat relayé vers
//! un endpoint compatible OpenAI factice.

use std::sync::{Arc, Mutex};

use axum::body::Body;
use axum::extract::State as AxumState;
use axum::http::{header, HeaderMap, Method, Request, StatusCode};
use axum::routing::{get, post};
use axum::{Json, Router};
use lavande_mail::tls::TlsOptions;
use lavande_mail_api::app;
use lavande_mail_api::discovery::DiscoveryEndpoints;
use lavande_mail_api::secrets::SecretBackend;
use lavande_mail_api::state::AppState;
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

/// Un appel reçu par l'endpoint factice : méthode, chemin, en-têtes et corps.
#[derive(Clone, Debug)]
struct Call {
    method: String,
    path: String,
    authorization: Option<String>,
    opencode_session: Option<String>,
    body: Value,
}

struct Mock {
    url: String,
    calls: Arc<Mutex<Vec<Call>>>,
}

impl Mock {
    fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }
}

/// Endpoint compatible OpenAI minimal : `/chat/completions` répond un message,
/// `/models` une liste, tout est journalisé pour vérifier ce que le démon envoie.
async fn start_mock() -> Mock {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let router = Router::new()
        .route(
            "/v1/chat/completions",
            post(
                |AxumState(calls): AxumState<Arc<Mutex<Vec<Call>>>>,
                 method: Method,
                 headers: HeaderMap,
                 Json(body): Json<Value>| async move {
                    let header_of = |name: &str| {
                        headers
                            .get(name)
                            .and_then(|value| value.to_str().ok())
                            .map(str::to_string)
                    };
                    calls.lock().unwrap().push(Call {
                        method: method.to_string(),
                        path: "/v1/chat/completions".to_string(),
                        authorization: header_of("authorization"),
                        opencode_session: header_of("x-opencode-session"),
                        body,
                    });
                    Json(json!({
                        "model": "modele-1",
                        "choices": [{ "message": { "role": "assistant", "content": "Bonjour" } }],
                        "usage": { "prompt_tokens": 7, "completion_tokens": 3 }
                    }))
                },
            ),
        )
        .route(
            "/v1/models",
            get(
                |AxumState(calls): AxumState<Arc<Mutex<Vec<Call>>>>| async move {
                    calls.lock().unwrap().push(Call {
                        method: "GET".to_string(),
                        path: "/v1/models".to_string(),
                        authorization: None,
                        opencode_session: None,
                        body: Value::Null,
                    });
                    Json(json!({
                        "data": [
                            { "id": "modele-2" },
                            { "id": "modele-1", "name": "Modèle 1" },
                            { "id": "modele-2" }
                        ]
                    }))
                },
            ),
        )
        .with_state(Arc::clone(&calls));

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let addr = listener.local_addr().expect("adresse");
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    Mock {
        url: format!("http://{addr}/v1"),
        calls,
    }
}

async fn setup() -> (TempDir, Arc<AppState>, Router, String) {
    let dir = TempDir::new().expect("tempdir");
    let state = Arc::new(
        AppState::open_with(
            dir.path(),
            TlsOptions::default(),
            DiscoveryEndpoints::default(),
            SecretBackend::File,
        )
        .await
        .expect("ouverture"),
    );
    let token = state.token().to_string();
    let router = app(Arc::clone(&state));
    (dir, state, router, token)
}

async fn send(
    router: &Router,
    token: &str,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, String) {
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::AUTHORIZATION, format!("Bearer {token}"));
    let body = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(serde_json::to_vec(&value).expect("sérialisation"))
        }
        None => Body::empty(),
    };
    let response = router
        .clone()
        .oneshot(builder.body(body).expect("requête"))
        .await
        .expect("oneshot");
    let status = response.status();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("corps");
    (status, String::from_utf8_lossy(&bytes).to_string())
}

async fn send_json(
    router: &Router,
    token: &str,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let (status, text) = send(router, token, method, path, body).await;
    let value = if text.is_empty() {
        Value::Null
    } else {
        serde_json::from_str(&text).unwrap_or_else(|error| panic!("{error} : {text}"))
    };
    (status, value)
}

async fn configure(router: &Router, token: &str, body: Value) -> Value {
    let (status, payload) =
        send_json(router, token, Method::PUT, "/api/ai/llm/config", Some(body)).await;
    assert_eq!(status, StatusCode::OK, "{payload}");
    payload
}

/// Rien de configuré : fournisseur `custom` par défaut, pas de clé, pas prêt.
#[tokio::test]
async fn the_default_config_is_empty_and_never_carries_a_key() {
    let (_dir, _state, router, token) = setup().await;

    let (status, text) = send(&router, &token, Method::GET, "/api/ai/llm/config", None).await;

    assert_eq!(status, StatusCode::OK, "{text}");
    let payload: Value = serde_json::from_str(&text).expect("json");
    assert_eq!(payload["config"]["provider"], "custom");
    assert_eq!(payload["config"]["endpoint"], "");
    assert_eq!(payload["config"]["model"], "");
    assert_eq!(payload["has_api_key"], false);
    assert_eq!(payload["ready"], false);
    assert!(!text.contains("apiKey"), "{text}");
    assert!(!text.contains("api_key\":\""), "{text}");
}

/// La clé part au coffre : la réponse ne dit que sa présence, et le fichier
/// `llm.json` n'en garde aucune trace.
#[tokio::test]
async fn saving_a_config_stores_the_key_in_the_vault_only() {
    let (_dir, state, router, token) = setup().await;

    let saved = configure(
        &router,
        &token,
        json!({
            "config": {
                "endpoint": "https://api.exemple.test/v1",
                "model": "modele-1",
                "provider": "custom"
            },
            "api_key": "sk-secret"
        }),
    )
    .await;

    assert_eq!(saved["has_api_key"], true);
    assert_eq!(saved["ready"], true);
    assert_eq!(saved["config"]["model"], "modele-1");
    assert!(saved.get("api_key").is_none(), "{saved}");

    let stored = std::fs::read_to_string(state.llm_path()).expect("llm.json");
    assert!(!stored.contains("sk-secret"), "{stored}");
    assert!(stored.contains("\"model\": \"modele-1\""), "{stored}");

    let (status, text) = send(&router, &token, Method::GET, "/api/ai/llm/config", None).await;
    assert_eq!(status, StatusCode::OK);
    assert!(!text.contains("sk-secret"), "{text}");
    assert!(text.contains("\"has_api_key\":true"), "{text}");
}

/// `clear_api_key` purge le coffre ; sans clé, `custom` n'est plus prêt.
#[tokio::test]
async fn clear_api_key_forgets_the_key() {
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": {
                "endpoint": "https://api.exemple.test/v1",
                "model": "modele-1",
                "provider": "custom"
            },
            "api_key": "sk-secret"
        }),
    )
    .await;

    let cleared = configure(
        &router,
        &token,
        json!({
            "config": {
                "endpoint": "https://api.exemple.test/v1",
                "model": "modele-1",
                "provider": "custom"
            },
            "clear_api_key": true
        }),
    )
    .await;

    assert_eq!(cleared["has_api_key"], false);
    assert_eq!(cleared["ready"], false);
}

/// Un PUT réussi prévient les autres appareils : la trame porte son propre
/// type, sans compte ni dossier.
#[tokio::test]
async fn saving_the_llm_config_publishes_its_event() {
    let (_dir, state, router, token) = setup().await;
    let mut receiver = state.events().subscribe();

    configure(
        &router,
        &token,
        json!({
            "config": {
                "endpoint": "https://api.exemple.test/v1",
                "model": "modele-1",
                "provider": "custom"
            }
        }),
    )
    .await;

    let (_, event) = receiver.try_recv().expect("événement");
    assert_eq!(event.kind, "llm-config-updated");
    assert_eq!(event.sse_name(), "llm-config-updated");
    assert!(event.account_id.is_empty());
    assert!(event.folder_path.is_empty());
    assert!(event.report.is_none());
    assert!(event.new_mails.is_empty());
}

/// Un fournisseur `copilot` n'est prêt que si le compte GitHub est branché.
#[tokio::test]
async fn the_copilot_provider_is_ready_only_once_connected() {
    let (_dir, _state, router, token) = setup().await;

    let saved = configure(
        &router,
        &token,
        json!({
            "config": { "endpoint": "", "model": "gpt-4o", "provider": "copilot" }
        }),
    )
    .await;

    assert_eq!(saved["config"]["provider"], "copilot");
    assert_eq!(saved["has_api_key"], false);
    assert_eq!(saved["ready"], false);
}

/// Sans clé serveur, le chat `custom` refuse en 400 avec la marche à suivre.
#[tokio::test]
async fn chat_without_a_server_key_is_a_400() {
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": {
                "endpoint": "https://api.exemple.test/v1",
                "model": "modele-1",
                "provider": "custom"
            }
        }),
    )
    .await;

    let (status, payload) = send_json(
        &router,
        &token,
        Method::POST,
        "/api/ai/chat",
        Some(json!({ "user": "Bonjour" })),
    )
    .await;

    assert_eq!(status, StatusCode::BAD_REQUEST, "{payload}");
    assert_eq!(payload["kind"], "llm");
    assert_eq!(payload["error"], "clé LLM serveur absente (Réglages → IA)");
}

/// Le fournisseur demandé pilote l'endpoint : `openai` sur une config `custom`
/// sans endpoint tombe sur `api.openai.com` et bute donc sur la clé absente,
/// pas sur « endpoint LLM absent ».
#[tokio::test]
async fn chat_with_the_openai_provider_uses_the_public_endpoint() {
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": { "endpoint": "", "model": "modele-1", "provider": "custom" }
        }),
    )
    .await;

    let (status, payload) = send_json(
        &router,
        &token,
        Method::POST,
        "/api/ai/chat",
        Some(json!({ "provider": "openai", "user": "Bonjour" })),
    )
    .await;

    assert_eq!(status, StatusCode::BAD_REQUEST, "{payload}");
    assert_eq!(payload["kind"], "llm");
    assert_eq!(payload["error"], "clé LLM serveur absente (Réglages → IA)");
}

/// Le chat `custom` relaie vers l'endpoint du serveur avec la clé du coffre et
/// compose le dialogue depuis `system` + `user`.
#[tokio::test]
async fn chat_relays_to_the_configured_endpoint() {
    let mock = start_mock().await;
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": {
                "endpoint": mock.url,
                "model": "modele-du-fichier",
                "provider": "custom"
            },
            "api_key": "sk-secret"
        }),
    )
    .await;

    let (status, payload) = send_json(
        &router,
        &token,
        Method::POST,
        "/api/ai/chat",
        Some(json!({
            "system": "Tu es bref.",
            "user": "Bonjour",
            "temperature": 0.6,
            "max_tokens": 64
        })),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{payload}");
    assert_eq!(payload["choices"][0]["message"]["content"], "Bonjour");

    let calls = mock.calls();
    assert_eq!(calls.len(), 1, "{calls:?}");
    let call = &calls[0];
    assert_eq!(call.method, "POST");
    assert_eq!(call.path, "/v1/chat/completions");
    assert_eq!(call.authorization.as_deref(), Some("Bearer sk-secret"));
    assert_eq!(call.opencode_session, None, "hôte sans x-opencode-session");
    assert_eq!(call.body["model"], "modele-du-fichier");
    assert_eq!(call.body["temperature"], 0.6);
    assert_eq!(call.body["max_tokens"], 64);
    assert_eq!(
        call.body["messages"],
        json!([
            { "role": "system", "content": "Tu es bref." },
            { "role": "user", "content": "Bonjour" }
        ])
    );
}

/// `messages` bruts du front historique passent tels quels, et le modèle du
/// corps l'emporte sur celui du fichier.
#[tokio::test]
async fn chat_forwards_raw_messages_unchanged() {
    let mock = start_mock().await;
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": { "endpoint": mock.url, "model": "modele-du-fichier", "provider": "custom" },
            "api_key": "sk-secret"
        }),
    )
    .await;

    let messages = json!([{ "role": "user", "content": "déjà formé" }]);
    let (status, payload) = send_json(
        &router,
        &token,
        Method::POST,
        "/api/ai/chat",
        Some(json!({ "model": "modele-du-corps", "messages": messages })),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{payload}");
    let calls = mock.calls();
    assert_eq!(calls[0].body["messages"], messages);
    assert_eq!(calls[0].body["model"], "modele-du-corps");
    assert!(
        calls[0].body.get("temperature").is_none(),
        "{:?}",
        calls[0].body
    );
}

/// Sans `llm.json`, le corps Copilot historique garde son contrat : 409 avec le
/// message « connecte ton compte ».
#[tokio::test]
async fn the_legacy_copilot_body_still_reaches_the_copilot_proxy() {
    let (_dir, _state, router, token) = setup().await;

    let (status, payload) = send_json(
        &router,
        &token,
        Method::POST,
        "/api/ai/chat",
        Some(json!({ "model": "gpt-4o", "messages": [{ "role": "user", "content": "bonjour" }] })),
    )
    .await;

    assert_eq!(status, StatusCode::CONFLICT, "{payload}");
    assert_eq!(payload["kind"], "copilot");
    assert_eq!(
        payload["error"],
        "Connecte ton compte GitHub Copilot dans les réglages IA."
    );
}

/// Le fournisseur `custom` liste les modèles de son endpoint, triés et dédoublonnés.
#[tokio::test]
async fn models_lists_the_endpoint_catalogue() {
    let mock = start_mock().await;
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": { "endpoint": mock.url, "model": "modele-1", "provider": "custom" },
            "api_key": "sk-secret"
        }),
    )
    .await;

    let (status, payload) =
        send_json(&router, &token, Method::GET, "/api/ai/llm/models", None).await;

    assert_eq!(status, StatusCode::OK, "{payload}");
    assert_eq!(
        payload,
        json!([
            { "id": "modele-1", "name": "Modèle 1" },
            { "id": "modele-2", "name": "modele-2" }
        ])
    );
}

/// Un endpoint injoignable rend une liste vide : la saisie libre reste utilisable.
#[tokio::test]
async fn absent_models_fall_back_to_an_empty_list() {
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": { "endpoint": "http://127.0.0.1:1/v1", "model": "modele-1", "provider": "custom" },
            "api_key": "sk-secret"
        }),
    )
    .await;

    let (status, payload) =
        send_json(&router, &token, Method::GET, "/api/ai/llm/models", None).await;

    assert_eq!(status, StatusCode::OK, "{payload}");
    assert_eq!(payload, json!([]));
}

/// Un probe réussi renvoie `ok` et la latence, sans jamais la clé.
#[tokio::test]
async fn probe_succeeds_against_a_reachable_endpoint() {
    let mock = start_mock().await;
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": { "endpoint": mock.url, "model": "modele-1", "provider": "custom" },
            "api_key": "sk-secret"
        }),
    )
    .await;

    let (status, text) = send(&router, &token, Method::POST, "/api/ai/llm/probe", None).await;

    assert_eq!(status, StatusCode::OK, "{text}");
    let payload: Value = serde_json::from_str(&text).expect("json");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["model"], "modele-1");
    assert!(payload["latency_ms"].is_u64(), "{payload}");
    assert!(payload.get("error").is_none(), "{payload}");
    assert!(!text.contains("sk-secret"), "{text}");
    assert_eq!(mock.calls().len(), 1, "le probe fait un seul aller-retour");
}

/// Un probe qui échoue est rapporté (`ok: false` + `error`), pas jeté en 5xx.
#[tokio::test]
async fn probe_reports_an_unreachable_endpoint() {
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": { "endpoint": "http://127.0.0.1:1/v1", "model": "modele-1", "provider": "custom" },
            "api_key": "sk-secret"
        }),
    )
    .await;

    let (status, payload) =
        send_json(&router, &token, Method::POST, "/api/ai/llm/probe", None).await;

    assert_eq!(status, StatusCode::OK, "{payload}");
    assert_eq!(payload["ok"], false);
    let error = payload["error"].as_str().expect("message d'erreur");
    assert!(error.contains("injoignable"), "{error}");
}

/// `/api/ai/chat` relaie `tools` et `tool_choice` au fournisseur OpenAI-compatible.
#[tokio::test]
async fn chat_forwards_tools_and_tool_choice() {
    let mock = start_mock().await;
    let (_dir, _state, router, token) = setup().await;
    configure(
        &router,
        &token,
        json!({
            "config": { "endpoint": mock.url, "model": "modele-1", "provider": "custom" },
            "api_key": "sk-secret"
        }),
    )
    .await;

    let (status, payload) = send_json(
        &router,
        &token,
        Method::POST,
        "/api/ai/chat",
        Some(json!({
            "system": "Assistant",
            "user": "Prépare une tâche",
            "tools": [{
                "type": "function",
                "function": {
                    "name": "prepare_task",
                    "description": "Prépare une tâche",
                    "parameters": { "type": "object" }
                }
            }],
            "tool_choice": "auto"
        })),
    )
    .await;

    assert_eq!(status, StatusCode::OK, "{payload}");
    let calls = mock.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(
        calls[0].body["tools"][0]["function"]["name"],
        "prepare_task"
    );
    assert_eq!(calls[0].body["tool_choice"], "auto");
}
