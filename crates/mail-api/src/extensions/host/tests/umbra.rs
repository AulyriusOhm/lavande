use super::*;
use axum::http::{HeaderMap, Method, StatusCode as S};
use axum::routing::delete;
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex as StdMutex;

#[derive(Default)]
struct Provider {
    calls: AtomicUsize,
    active: AtomicBool,
}

fn connect(url: &str, token: &str) -> Value {
    json!({"action":"connect","url":url,"token":token})
}

async fn mock(info_status: S, list_status: S) -> (String, Arc<Provider>) {
    let state = Arc::new(Provider::default());
    let app = Router::new()
        .route("/api/v1/umbra/info", get(move |State(state): State<Arc<Provider>>, headers: HeaderMap| async move {
            state.calls.fetch_add(1, Ordering::SeqCst);
            let status = if headers["authorization"] == "Bearer token-private" { info_status } else { S::UNAUTHORIZED };
            (status, [("location", "/api/v1/aliases")], Json(json!({"name":"Umbra", "version":"0.10.0", "capabilities":{"llm_filter":true}, "secret":"token-private"})))
        }))
        .route("/api/v1/aliases", get(move |State(state): State<Arc<Provider>>, headers: HeaderMap| async move {
            state.calls.fetch_add(1, Ordering::SeqCst);
            assert_eq!(headers["authorization"], "Bearer token-private");
            assert_eq!(headers["accept"], "application/json");
            assert_eq!(headers["x-requested-with"], "XMLHttpRequest");
            (list_status, Json(json!({
                "data":[{"id":"al_1","email":"shop@example.org","active":state.active.load(Ordering::SeqCst),"llm_filter":{"prompt":"token-private"}}],
                "meta":{"last_page":2}
            })))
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
    (serve(app).await, state)
}

async fn serve(app: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    url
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

async fn session(app: &Router) -> Value {
    call(app, "GET", "/store/umbra/session", Value::Null, S::OK).await
}

#[tokio::test]
async fn umbra_and_addy_round_trip_with_explicit_actions() {
    for (status, provider) in [(S::OK, "Umbra"), (S::NOT_FOUND, "Addy.io")] {
        let (_dir, app) = app().await;
        let (url, remote) = mock(status, S::OK).await;
        action(&app, connect(&url, "token-private"), S::FORBIDDEN).await;
        assert_eq!(session(&app).await, Value::Null);
        enable(&app, true).await;
        assert_eq!(session(&app).await, Value::Null);
        let check = json!({"action":"status"});
        assert_eq!(
            action(&app, check.clone(), S::OK).await["destination"],
            Value::Null
        );
        assert_eq!(remote.calls.load(Ordering::SeqCst), 0);
        let list = action(&app, connect(&url, "token-private"), S::OK).await;
        let binding = &list["binding"];
        assert!(binding.is_string());
        assert_eq!(list["provider"], provider);
        assert_eq!(list["capabilities"]["llm_filter"], status == S::OK);
        assert_eq!(list["capabilities"]["compose"], status == S::OK);
        assert_eq!(
            session(&app).await,
            json!({"sha256":digest(),"destination":url,"binding":binding})
        );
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
        assert_eq!(session(&app).await, Value::Null);
        action(&app, read, S::FORBIDDEN).await;
        enable(&app, true).await;
        assert_eq!(
            action(&app, check.clone(), S::OK).await["destination"],
            Value::Null
        );
        let reconnected = action(&app, connect(&url, "token-private"), S::OK).await;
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
        assert_eq!(session(&app).await, Value::Null);
    }
}

#[tokio::test]
async fn umbra_filter_and_description_writes_require_explicit_permissions() {
    let dir = tempfile::tempdir().unwrap();
    let state = AppState::open_with(
        dir.path(),
        TlsOptions::default(),
        Default::default(),
        SecretBackend::File,
    )
    .await
    .unwrap();
    for permissions in [
        [Capability::Credentials, Capability::Network],
        [Capability::Credentials, Capability::RemoteWrite],
    ] {
        let context = Context::for_package(&state, "umbra", &permissions);
        let connection = context
            .prepare("http://127.0.0.1:1", "token-private".into())
            .unwrap();
        for method in [Method::PUT, Method::PATCH] {
            let error = connection
                .request(method, "/api/v1/aliases/a1", Some(json!({})))
                .await
                .unwrap_err();
            assert_eq!(error.status(), S::FORBIDDEN);
        }
    }
}

type Step = (&'static str, Value, S, Value);

#[derive(Default)]
struct Script(StdMutex<VecDeque<Step>>);

impl Script {
    fn expect(&self, route: &'static str, body: Value, status: S, reply: Value) {
        self.0
            .lock()
            .unwrap()
            .push_back((route, body, status, reply));
    }

    fn info(&self) {
        self.expect("GET /api/v1/umbra/info", Value::Null, S::OK, json!({
            "name":"Umbra", "version":"0.15.1", "llm_configured":true,
            "capabilities":{"llm_filter":true,"quarantine":true,"filter_logs":true,"secret":"token-private"},
            "supported_filter_actions":["quarantine"]
        }));
    }

    fn done(&self) {
        assert!(self.0.lock().unwrap().is_empty());
    }
}

async fn scripted(app: &Router) -> (Value, Arc<Script>) {
    let script = Arc::new(Script::default());
    let remote = Router::new()
        .fallback(
            |State(script): State<Arc<Script>>, req: Request<Body>| async move {
                let (parts, body) = req.into_parts();
                let bytes = to_bytes(body, 32768).await.unwrap();
                let mut steps = script.0.lock().unwrap();
                let (route, input, status, reply) =
                    steps.pop_front().expect("appel fournisseur inattendu");
                assert_eq!(parts.headers["authorization"], "Bearer token-private");
                assert_eq!(format!("{} {}", parts.method, parts.uri), route);
                if input.is_null() {
                    assert!(bytes.is_empty());
                } else {
                    assert_eq!(parts.headers["content-type"], "application/json");
                    assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), input);
                }
                (status, Json(reply))
            },
        )
        .with_state(script.clone());
    let url = serve(remote).await;
    enable(app, true).await;
    script.info();
    script.expect(
        "GET /api/v1/aliases?page%5Bnumber%5D=1&page%5Bsize%5D=25",
        Value::Null,
        S::OK,
        json!({"data":[]}),
    );
    let first = action(app, connect(&url, "token-private"), S::OK).await;
    assert_eq!(first["capabilities"]["compose"], true);
    (first["binding"].clone(), script)
}

fn alias() -> Value {
    json!({"id":"a1","email":"shop@example.test","active":true,"description":"Achats","emails_forwarded":4})
}

fn message(binding: &Value) -> Value {
    json!({"action":"send","binding":binding,"id":"a1","email":"shop@example.test",
        "to":"dest@example.invalid","subject":"Objet","body":"Texte\nseul"})
}

#[tokio::test]
async fn umbra_minimizes_responses_and_writes_only_explicit_fields() {
    let (_dir, app) = app().await;
    let (binding, remote) = scripted(&app).await;
    let mut details = alias();
    details["recipients"] = json!([{"email":"token-private"}]);
    details["decision_criteria"] = json!("token-private");
    remote.info();
    remote.expect(
        "GET /api/v1/aliases?page%5Bnumber%5D=2&page%5Bsize%5D=25&filter%5Bsearch%5D=a%2Bb%26x%3D1",
        Value::Null,
        S::OK,
        json!({"data":[details],"links":{"next":"https://token-private"}}),
    );
    let result = action(
        &app,
        json!({"action":"list","binding":binding,"page":2,"search":"a+b&x=1"}),
        S::OK,
    )
    .await;
    assert_eq!(result["aliases"], json!([alias()]));
    assert_eq!(result["more"], true);
    remote.info();
    remote.expect(
        "GET /api/v1/aliases/a1",
        Value::Null,
        S::OK,
        json!({"data":details}),
    );
    let inspect = action(
        &app,
        json!({"action":"inspect_alias","binding":binding,"id":"a1"}),
        S::OK,
    )
    .await;
    assert_eq!(
        inspect,
        json!({"alias":alias(),"capabilities":result["capabilities"],"llm_configured":true})
    );
    remote.expect(
        "GET /api/v1/domain-options", Value::Null, S::OK,
        json!({"data":["example.test","//bad"],"defaultAliasDomain":"example.test","secret":"token-private"}),
    );
    assert_eq!(
        action(&app, json!({"action":"domains","binding":binding}), S::OK).await,
        json!({"domains":["example.test"],"default_domain":"example.test"})
    );
    remote.expect(
        "POST /api/v1/aliases",
        json!({"domain":"example.test","format":"random_characters","description":"Achats"}),
        S::CREATED,
        json!({"data":details}),
    );
    let create =
        json!({"action":"create","binding":binding,"domain":"example.test","description":"Achats"});
    assert_eq!(action(&app, create.clone(), S::OK).await, alias());
    let mut custom = create;
    custom["local_part"] = json!("other");
    remote.expect(
        "POST /api/v1/aliases",
        json!({"domain":"example.test","format":"custom","local_part":"other","description":"Achats"}),
        S::CREATED,
        json!({"data":details}),
    );
    action(&app, custom, S::BAD_GATEWAY).await;
    remote.expect(
        "PATCH /api/v1/aliases/a1",
        json!({"description":"Achats"}),
        S::OK,
        json!({"data":details}),
    );
    assert_eq!(
        action(
            &app,
            json!({"action":"update","binding":binding,"id":"a1","description":"Achats"}),
            S::OK
        )
        .await,
        alias()
    );
    let filter = json!({"enabled":true,"prompt":"Commandes","on_error":"forward","threshold":0.6,"bypass_replies":true});
    let mut patch = filter.clone();
    patch["action"] = json!("quarantine");
    let mut reply = patch.clone();
    reply["rules"] =
        json!([{"condition":"subject_contains","value":"token-private","action":"forward"}]);
    remote.info();
    remote.expect(
        "GET /api/v1/umbra/aliases/a1/filter",
        Value::Null,
        S::OK,
        reply.clone(),
    );
    assert_eq!(
        action(
            &app,
            json!({"action":"filter","binding":binding,"id":"a1"}),
            S::OK
        )
        .await,
        filter
    );
    remote.info();
    remote.expect("PUT /api/v1/umbra/aliases/a1/filter", patch, S::OK, reply);
    assert_eq!(
        action(
            &app,
            json!({"action":"save_filter","binding":binding,"id":"a1","filter":filter}),
            S::OK
        )
        .await,
        filter
    );
    remote.done();
}

#[tokio::test]
async fn umbra_logs_and_release_require_matching_confirmation() {
    let (_dir, app) = app().await;
    let (binding, remote) = scripted(&app).await;
    remote.info();
    remote.expect("GET /api/v1/umbra/logs?limit=25&cursor=Ab_c-1&decision=quarantined&alias_id=a1", Value::Null, S::OK, json!({
        "next_cursor":"Ab_c-2", "data":[{"id":"l1","alias_id":"a1","alias_address":"shop@example.test",
        "from":"dest@example.invalid","subject":"Objet","received_at":"2026-01-01T12:00:00Z","decision":"quarantined",
        "llm_reason":"Indésirable","releasable":true,"released_at":null,"model":"token-private","body":"token-private"}]
    }));
    let page = action(&app, json!({"action":"logs","binding":binding,"cursor":"Ab_c-1","decision":"quarantined","alias_id":"a1"}), S::OK).await;
    assert_eq!(page["next_cursor"], "Ab_c-2");
    assert_eq!(page["data"][0]["releasable"], true);
    for (id, released, already, delivered, status) in [
        ("l1", true, false, 1, S::OK),
        ("l1", true, true, 0, S::OK),
        ("l1", true, false, 0, S::BAD_GATEWAY),
        ("other", true, false, 1, S::BAD_GATEWAY),
        ("l1", false, false, 1, S::BAD_GATEWAY),
    ] {
        remote.info();
        remote.expect("POST /api/v1/umbra/logs/l1/release", Value::Null, S::OK, json!({"id":id,"released":released,"already_released":already,"delivered":delivered,"extra":"token-private"}));
        let output = action(
            &app,
            json!({"action":"release","binding":binding,"id":"l1"}),
            status,
        )
        .await;
        if status == S::OK {
            assert_eq!(output, json!({"released":true,"already_released":already}));
        }
    }
    remote.done();
}

#[tokio::test]
async fn umbra_send_verifies_sender_and_single_delivery_without_retries() {
    let (_dir, app) = app().await;
    let (binding, remote) = scripted(&app).await;
    let send = message(&binding);
    for (field, value) in [("id", json!("other")), ("deleted_at", json!("2026-01-01"))] {
        let mut wrong = alias();
        wrong[field] = value;
        for input in [
            json!({"action":"inspect_alias","binding":binding,"id":"a1"}),
            send.clone(),
        ] {
            remote.info();
            remote.expect(
                "GET /api/v1/aliases/a1",
                Value::Null,
                S::OK,
                json!({"data":wrong}),
            );
            action(&app, input, S::BAD_GATEWAY).await;
        }
    }
    for (field, value) in [
        ("active", json!(false)),
        ("email", json!("other@example.test")),
    ] {
        let mut wrong = alias();
        wrong[field] = value;
        remote.info();
        remote.expect(
            "GET /api/v1/aliases/a1",
            Value::Null,
            S::OK,
            json!({"data":wrong}),
        );
        let error = action(&app, send.clone(), S::CONFLICT).await;
        assert_eq!(error["kind"], "alias_inactive");
    }
    for recipient in ["me+tag=x@example.org", "o'connor@example.org"] {
        let mut reply = send.clone();
        reply["to"] = json!(recipient);
        remote.info();
        remote.expect(
            "GET /api/v1/aliases/a1",
            Value::Null,
            S::OK,
            json!({"data":alias()}),
        );
        remote.expect(
            "POST /api/v1/aliases/compose",
            json!({"alias_id":"a1","from_name":"shop@example.test","to":[recipient],
                "subject":"Objet","body":"Texte\nseul"}),
            S::OK,
            json!({"data":{"sent":[{"id":"ok","to":recipient}],"failed":[]}}),
        );
        assert_eq!(action(&app, reply, S::OK).await, json!({"sent":true}));
    }
    let receipt = json!({"id":"token-private","to":"dest@example.invalid"});
    for (upstream, data, status) in [
        (S::OK, json!({"sent":[receipt],"failed":[]}), S::OK),
        (S::OK, json!({"sent":[],"failed":[]}), S::BAD_GATEWAY),
        (
            S::OK,
            json!({"sent":[receipt, receipt],"failed":[]}),
            S::BAD_GATEWAY,
        ),
        (
            S::OK,
            json!({"sent":[receipt],"failed":["token-private"]}),
            S::BAD_GATEWAY,
        ),
        (
            S::OK,
            json!({"sent":[{"id":"x","to":"other@example.test"}],"failed":[]}),
            S::BAD_GATEWAY,
        ),
        (S::OK, json!({"sent":[receipt]}), S::BAD_GATEWAY),
        (
            S::BAD_GATEWAY,
            json!({"message":"token-private"}),
            S::BAD_GATEWAY,
        ),
    ] {
        remote.info();
        remote.expect(
            "GET /api/v1/aliases/a1",
            Value::Null,
            S::OK,
            json!({"data":alias()}),
        );
        remote.expect(
            "POST /api/v1/aliases/compose",
            json!({"alias_id":"a1","from_name":"shop@example.test","to":["dest@example.invalid"],
                "subject":"Objet","body":"Texte\nseul"}),
            upstream,
            json!({"data":data}),
        );
        let output = action(&app, send.clone(), status).await;
        if status == S::OK {
            assert_eq!(output, json!({"sent":true}));
        }
    }
    remote.done();
}

#[tokio::test]
async fn umbra_rejects_bad_input_before_network_and_rechecks_capabilities() {
    let (_dir, app) = app().await;
    let (binding, remote) = scripted(&app).await;
    for mut request in [
        json!({"action":"delete","id":"a1"}),
        json!({"action":"list","page":1,"search":"a\nb"}),
        json!({"action":"create","domain":"bad/path","description":""}),
        json!({"action":"create","domain":"example.test","local_part":"a..b","description":""}),
        json!({"action":"create","domain":"example.test","local_part":"a=b","description":""}),
        json!({"action":"create","domain":"example.test","local_part":"shop+tag","description":""}),
        json!({"action":"update","id":"a1","description":"test","active":false}),
        json!({"action":"inspect_alias","id":"export"}),
        json!({"action":"inspect_alias","id":"a1","email":"shop@example.test"}),
        json!({"action":"filter","id":"../a"}),
        json!({"action":"logs","decision":"dropped"}),
        json!({"action":"logs","alias_id":"a&b"}),
        json!({"action":"logs","cursor":"foo&limit=200"}),
        json!({"action":"release","id":"%2F"}),
    ] {
        request["binding"] = binding.clone();
        action(&app, request, S::BAD_REQUEST).await;
    }
    for (field, value) in [
        ("threshold", json!(0.96)),
        ("rules", json!([])),
        ("on_error", json!("drop")),
        ("prompt", json!("x".repeat(4001))),
        ("prompt", json!("  \n ")),
    ] {
        let mut filter = json!({"enabled":true,"prompt":"Factures","on_error":"forward","threshold":0.5,"bypass_replies":false});
        filter[field] = value;
        action(
            &app,
            json!({"action":"save_filter","binding":binding,"id":"a1","filter":filter}),
            S::BAD_REQUEST,
        )
        .await;
    }
    for (field, value) in [
        ("to", json!("a@b.test,c@d.test")),
        ("to", json!("a..b@example.test")),
        ("to", json!("name <a@b.test>")),
        ("to", json!("a@b.test\r\nBcc: c@d.test")),
        ("subject", json!("A\nB")),
        ("body", json!(" ")),
        ("body", json!("é".repeat(10241))),
        ("cc", json!([])),
        ("html_body", json!("<b>")),
        ("from_name", json!("Alice")),
    ] {
        let mut input = message(&binding);
        input[field] = value;
        action(&app, input, S::BAD_REQUEST).await;
    }
    action(&app, message(&json!("stale")), S::CONFLICT).await;
    for version in ["0.9.9", "0.10", "garbage"] {
        remote.expect("GET /api/v1/umbra/info", Value::Null, S::OK, json!({"name":"Umbra","version":version,"capabilities":{"compose":true,"reverse_alias":true}}));
        action(&app, message(&binding), S::BAD_REQUEST).await;
    }
    for request in [
        json!({"action":"logs","binding":binding}),
        json!({"action":"filter","binding":binding,"id":"a1"}),
        json!({"action":"release","binding":binding,"id":"l1"}),
    ] {
        remote.expect("GET /api/v1/umbra/info", Value::Null, S::OK,
            json!({"name":"Umbra","capabilities":{"llm_filter":true},"supported_filter_actions":["block"]}));
        action(&app, request, S::BAD_REQUEST).await;
    }
    for request in [
        message(&binding),
        json!({"action":"inspect_alias","binding":binding,"id":"a1"}),
        json!({"action":"logs","binding":binding}),
        json!({"action":"filter","binding":binding,"id":"a1"}),
        json!({"action":"release","binding":binding,"id":"l1"}),
    ] {
        remote.expect(
            "GET /api/v1/umbra/info",
            Value::Null,
            S::NOT_FOUND,
            Value::Null,
        );
        action(&app, request, S::BAD_REQUEST).await;
    }
    remote.done();
}

#[tokio::test]
#[ignore = "requires a disposable Umbra instance with 28 example.test aliases"]
async fn disposable_umbra_round_trip() {
    let url = std::env::var("LAVANDE_TEST_UMBRA_URL").unwrap();
    let token = std::env::var("LAVANDE_TEST_UMBRA_TOKEN").unwrap();
    let port = url.strip_prefix("http://127.0.0.1:").unwrap();
    assert!(port.parse::<u16>().is_ok_and(|port| port > 0));
    let (_dir, app) = app().await;
    enable(&app, true).await;
    action(&app, connect(&url, "refused-test-token"), S::BAD_GATEWAY).await;
    assert_eq!(
        action(&app, json!({"action":"status"}), S::OK).await,
        Value::Null
    );
    let first = action(&app, connect(&url, &token), S::OK).await;
    assert_eq!(first["provider"], "Umbra");
    assert_eq!(first["aliases"].as_array().unwrap().len(), 25);
    assert_eq!(first["more"], true);
    let binding = &first["binding"];
    let list = json!({"action":"list","binding":binding,"page":2});
    let second = action(&app, list.clone(), S::OK).await;
    let aliases = second["aliases"].as_array().unwrap();
    assert_eq!(aliases.len(), 3);
    assert_eq!(second["more"], false);
    let alias = &aliases[0];
    assert!(alias["email"].as_str().unwrap().ends_with("@example.test"));
    assert_eq!(alias["active"], true);
    for active in [false, true] {
        action(
            &app,
            json!({"action":"set_active","binding":binding,"id":alias["id"],"active":active}),
            S::OK,
        )
        .await;
        let refreshed = action(&app, list.clone(), S::OK).await;
        let entry = refreshed["aliases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["id"] == alias["id"])
            .unwrap();
        assert_eq!(entry["active"], active);
    }
    assert_eq!(first["capabilities"]["compose"], true);
    assert_eq!(first["llm_configured"], false);
    let inspected = action(
        &app,
        json!({"action":"inspect_alias","binding":binding,"id":alias["id"]}),
        S::OK,
    )
    .await;
    assert_eq!(&inspected["alias"], alias);
    assert_eq!(inspected["capabilities"], first["capabilities"]);
    assert_eq!(inspected["llm_configured"], first["llm_configured"]);
    let domains = action(&app, json!({"action":"domains","binding":binding}), S::OK).await;
    assert_eq!(domains["default_domain"], "example.test");
    let created = action(&app, json!({"action":"create","binding":binding,"domain":"example.test","local_part":"lavande","description":"Test"}), S::OK).await;
    assert_eq!(created["email"], "lavande@example.test");
    assert_eq!(created["description"], "Test");
    let id = &created["id"];
    let changed = action(
        &app,
        json!({"action":"update","binding":binding,"id":id,"description":"Achats & factures"}),
        S::OK,
    )
    .await;
    assert_eq!(changed["description"], "Achats & factures");
    let found = action(
        &app,
        json!({"action":"list","binding":binding,"page":1,"search":"Achats & factures"}),
        S::OK,
    )
    .await;
    assert_eq!(found["aliases"], json!([changed]));
    let read = json!({"action":"filter","binding":binding,"id":id});
    assert_eq!(action(&app, read.clone(), S::OK).await["enabled"], false);
    let filter = json!({"enabled":true,"prompt":"Factures uniquement","on_error":"quarantine","threshold":0.7,"bypass_replies":false});
    assert_eq!(
        action(
            &app,
            json!({"action":"save_filter","binding":binding,"id":id,"filter":filter}),
            S::OK
        )
        .await,
        filter
    );
    assert_eq!(action(&app, read, S::OK).await, filter);
    let logs = action(
        &app,
        json!({"action":"logs","binding":binding,"alias_id":id,"decision":"quarantined"}),
        S::OK,
    )
    .await;
    assert_eq!(logs, json!({"data":[],"next_cursor":null}));
    if std::env::var("LAVANDE_TEST_UMBRA_SMTP").as_deref() == Ok("sink") {
        let sender = first["aliases"]
            .as_array()
            .unwrap()
            .iter()
            .find(|alias| alias["email"] == "alias1@example.test")
            .unwrap();
        let result = action(
            &app,
            json!({
                "action":"send","binding":binding,"id":sender["id"],"email":sender["email"],
                "to":"dest@example.invalid","subject":"Lavande alias","body":"Test Umbra local"
            }),
            S::OK,
        )
        .await;
        assert_eq!(result, json!({"sent":true}));
    }
    action(
        &app,
        json!({"action":"disconnect","binding":binding}),
        S::OK,
    )
    .await;
    assert_eq!(
        action(&app, json!({"action":"status"}), S::OK).await,
        Value::Null
    );
    action(&app, list, S::CONFLICT).await;
}

#[tokio::test]
async fn refuses_redirects_errors_and_invalid_destinations_without_saving_tokens() {
    let (_dir, app) = app().await;
    enable(&app, true).await;
    for url in [
        "http://example.org",
        "https://a:b@example.org",
        "https://example.org/api",
        "https://example.org/?token=test",
    ] {
        action(&app, connect(url, "token-private"), S::BAD_REQUEST).await;
    }
    for status in [
        S::TEMPORARY_REDIRECT,
        S::UNAUTHORIZED,
        S::INTERNAL_SERVER_ERROR,
    ] {
        let (url, remote) = mock(status, S::OK).await;
        action(&app, connect(&url, "token-private"), S::BAD_GATEWAY).await;
        assert_eq!(remote.calls.load(Ordering::SeqCst), 1);
    }
    for status in [S::FORBIDDEN, S::TOO_MANY_REQUESTS] {
        let (url, remote) = mock(S::OK, status).await;
        action(&app, connect(&url, "token-private"), S::BAD_GATEWAY).await;
        assert_eq!(remote.calls.load(Ordering::SeqCst), 2);
        assert_eq!(
            action(&app, json!({"action":"status"}), S::OK).await,
            Value::Null
        );
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    action(&app, connect(&url, "token-private"), S::BAD_GATEWAY).await;
    assert_eq!(
        action(&app, json!({"action":"status"}), S::OK).await["destination"],
        Value::Null
    );
}
