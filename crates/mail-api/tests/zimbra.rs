//! Zimbra SOAP : `GetInfo`, filtres et message d'absence d'un compte, servis par
//! un faux Zimbra en boucle locale et appelés par le routeur, sans réseau.

use std::fs;
use std::sync::{Arc, Mutex};

use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::{header, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::Router;
use lavande_mail::model::{Address, Flags, Message, PgpState};
use lavande_mail::tls::TlsOptions;
use lavande_mail_api::app;
use lavande_mail_api::secrets::{AccountSecrets, SecretBackend};
use lavande_mail_api::state::AppState;
use serde_json::{json, Value};
use tempfile::TempDir;
use tower::ServiceExt;

const AUTH_ANSWER: &str = r#"{"Header":{"context":{"_jsns":"urn:zimbra"}},
    "Body":{"AuthResponse":{"_jsns":"urn:zimbraAccount","authToken":"jeton-1","lifetime":43199999}}}"#;

const INFO_ANSWER: &str = r#"{"Header":{"context":{"_jsns":"urn:zimbra"}},
    "Body":{"GetInfoResponse":{"_jsns":"urn:zimbraAccount",
    "name":"roman@exemple.tld","id":"7f2c","version":"9.0.0_GA_4642"}}}"#;

const REFUSED_ANSWER: &str = r#"{"Body":{"Fault":{"Reason":{"Text":"authentication failed for [roman]"},
    "Detail":{"Error":{"Code":"account.AUTH_FAILED"}}}}}"#;

const FAILURE_ANSWER: &str = r#"{"Body":{"Fault":{"Reason":{"Text":"service failure"},
    "Detail":{"Error":{"Code":"service.FAILURE"}}}}}"#;

/// Deux règles : la première dans le sous-ensemble du client, la seconde avec
/// une action qu'il ne sait pas réécrire.
const FILTERS_ANSWER: &str = r#"{"Header":{"context":{"_jsns":"urn:zimbra"}},
    "Body":{"GetFilterRulesResponse":{"_jsns":"urn:zimbraMail","filterRules":[{"filterRule":[
    {"name":"facture","active":true,
     "filterTests":[{"condition":"anyof","headerTest":[
        {"header":"Subject","stringComparison":"contains","value":"facture"}]}],
     "filterActions":[{"actionFileInto":[{"folderPath":"Factures"}]}]},
    {"name":"alerte","active":true,
     "filterTests":[{"condition":"allof","addressTest":[
        {"header":"from","part":"domain","stringComparison":"is","value":"exemple.tld"}]}],
     "filterActions":[{"actionNotify":[{"a":"autre@exemple.tld"}]}]}]}]}}}"#;

const VACATION_ANSWER: &str = r#"{"Body":{"GetPrefsResponse":{"_jsns":"urn:zimbraAccount","pref":[
    {"name":"zimbraPrefOutOfOfficeReplyEnabled","_content":"TRUE"},
    {"name":"zimbraPrefOutOfOfficeReply","_content":"Absent jusqu'à lundi."},
    {"name":"zimbraPrefOutOfOfficeFromDate","_content":"20260101000000Z"},
    {"name":"zimbraPrefOutOfOfficeUntilDate","_content":""}]}}}"#;

const WRITTEN_ANSWER: &str = r#"{"Body":{"ModifyFilterRulesResponse":{"_jsns":"urn:zimbraMail"}}}"#;

const PREFS_WRITTEN: &str = r#"{"Body":{"ModifyPrefsResponse":{"_jsns":"urn:zimbraAccount"}}}"#;

const TAGS_ANSWER: &str = r#"{"Body":{"GetTagResponse":{"_jsns":"urn:zimbraMail","tag":[
    {"id":"1","name":"Travail","color":5,"u":0,"n":3},
    {"id":"2","name":"À lire","color":0}]}}}"#;

const CREATED_ANSWER: &str = r#"{"Body":{"CreateTagResponse":{"_jsns":"urn:zimbraMail",
    "tag":{"id":"9","name":"Projet","color":3,"n":0}}}}"#;

const TAG_ACTION_DONE: &str = r#"{"Body":{"TagActionResponse":{"_jsns":"urn:zimbraMail","action":{"op":"update","id":"9"}}}}"#;

const MSG_ACTION_DONE: &str = r#"{"Body":{"MsgActionResponse":{"_jsns":"urn:zimbraMail"}}}"#;

const SEARCH_ANSWER: &str = r#"{"Body":{"SearchResponse":{"_jsns":"urn:zimbraMail",
    "sortBy":"dateDesc","more":false,"m":[{"id":"258","su":"Planning"}]}}}"#;

const EMPTY_SEARCH: &str = r#"{"Body":{"SearchResponse":{"_jsns":"urn:zimbraMail",
    "more":false,"m":[]}}}"#;

const MESSAGE_ANSWER: &str = r#"{"Body":{"GetMsgResponse":{"_jsns":"urn:zimbraMail",
    "m":[{"id":"258","t":"1","tn":"Travail"}]}}}"#;

const GAL_ANSWER: &str = r#"{"Body":{"AutoCompleteGalResponse":{"_jsns":"urn:zimbraAccount",
    "more":false,"cn":[
    {"id":"7f2c","fileAsStr":"Roman FELDEN","email":"roman@exemple.tld","type":"account"},
    {"id":"81aa","fileAsStr":"Équipe support","email":"support@exemple.tld","type":"group"}]}}}"#;

const FREEBUSY_ANSWER: &str = r#"{"Body":{"GetFreeBusyResponse":{"_jsns":"urn:zimbraMail","usr":[
    {"id":"camille@exemple.tld","b":[{"s":1767225600000,"e":1767229200000}],
     "t":[{"s":1767232800000,"e":1767236400000}]},
    {"id":"support@exemple.tld","u":[{"s":1767225600000,"e":1767236400000}]}]}}}"#;

/// Faux Zimbra : une réponse par opération, et les corps reçus dans l'ordre.
#[derive(Clone)]
struct Zimbra {
    auth: &'static str,
    info: &'static str,
    filters: &'static str,
    written: &'static str,
    prefs: &'static str,
    prefs_written: &'static str,
    tags: &'static str,
    created: &'static str,
    tag_action: &'static str,
    search: &'static str,
    message: &'static str,
    msg_action: &'static str,
    gal: &'static str,
    free_busy: &'static str,
    seen: Arc<Mutex<Vec<Value>>>,
}

impl Zimbra {
    fn new() -> Self {
        Self {
            auth: AUTH_ANSWER,
            info: INFO_ANSWER,
            filters: FILTERS_ANSWER,
            written: WRITTEN_ANSWER,
            prefs: VACATION_ANSWER,
            prefs_written: PREFS_WRITTEN,
            tags: TAGS_ANSWER,
            created: CREATED_ANSWER,
            tag_action: TAG_ACTION_DONE,
            search: SEARCH_ANSWER,
            message: MESSAGE_ANSWER,
            msg_action: MSG_ACTION_DONE,
            gal: GAL_ANSWER,
            free_busy: FREEBUSY_ANSWER,
            seen: Arc::new(Mutex::new(Vec::new())),
        }
    }

    fn requests(&self) -> Vec<Value> {
        self.seen.lock().expect("journal").clone()
    }
}

async fn soap_answer(State(zimbra): State<Zimbra>, body: String) -> Response {
    let request: Value = serde_json::from_str(&body).unwrap_or(Value::Null);
    zimbra.seen.lock().expect("journal").push(request.clone());
    let called = &request["Body"];
    let answer = if called.get("AuthRequest").is_some() {
        zimbra.auth
    } else if called.get("GetInfoRequest").is_some() {
        zimbra.info
    } else if called.get("GetFilterRulesRequest").is_some() {
        zimbra.filters
    } else if called.get("ModifyFilterRulesRequest").is_some() {
        zimbra.written
    } else if called.get("GetPrefsRequest").is_some() {
        zimbra.prefs
    } else if called.get("ModifyPrefsRequest").is_some() {
        zimbra.prefs_written
    } else if called.get("GetTagRequest").is_some() {
        zimbra.tags
    } else if called.get("CreateTagRequest").is_some() {
        zimbra.created
    } else if called.get("TagActionRequest").is_some() {
        zimbra.tag_action
    } else if called.get("SearchRequest").is_some() {
        zimbra.search
    } else if called.get("GetMsgRequest").is_some() {
        zimbra.message
    } else if called.get("MsgActionRequest").is_some() {
        zimbra.msg_action
    } else if called.get("AutoCompleteGalRequest").is_some() {
        zimbra.gal
    } else if called.get("GetFreeBusyRequest").is_some() {
        zimbra.free_busy
    } else {
        FAILURE_ANSWER
    };
    (
        StatusCode::OK,
        [(header::CONTENT_TYPE, "application/json; charset=utf-8")],
        answer,
    )
        .into_response()
}

/// Faux serveur SOAP en boucle locale ; rend son hôte (`127.0.0.1:<port>`).
async fn serve(zimbra: Zimbra) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("écoute");
    let address = listener.local_addr().expect("adresse locale");
    let server = Router::new().fallback(any(soap_answer)).with_state(zimbra);
    tokio::spawn(async move {
        axum::serve(listener, server)
            .await
            .expect("serveur de test");
    });
    format!("127.0.0.1:{}", address.port())
}

async fn state() -> (TempDir, Arc<AppState>) {
    let directory = tempfile::tempdir().expect("répertoire temporaire");
    let state = AppState::open_with(
        directory.path(),
        TlsOptions::default(),
        Default::default(),
        SecretBackend::File,
    )
    .await
    .expect("état");
    (directory, Arc::new(state))
}

fn account(id: &str, host: &str, email: &str) -> Value {
    json!({
        "id": id,
        "label": "Pro",
        "email": email,
        "username": email,
        "imap": { "host": host, "port": 993, "encryption": "tls" },
        "smtp": { "host": "smtp.exemple.tld", "port": 465, "encryption": "tls" },
        "auth": { "kind": "password", "password": "secret-en-clair" },
    })
}

fn oauth_account(id: &str, email: &str) -> Value {
    json!({
        "id": id,
        "label": "Google",
        "email": email,
        "username": email,
        "imap": { "host": "imap.gmail.com", "port": 993, "encryption": "tls" },
        "smtp": { "host": "smtp.gmail.com", "port": 465, "encryption": "tls" },
        "auth": { "kind": "o_auth2", "client_id": "client",
                  "token_endpoint": "https://oauth2.googleapis.com/token" },
    })
}

async fn link_account(
    directory: &TempDir,
    state: &Arc<AppState>,
    account: Value,
    secrets: AccountSecrets,
) {
    let id = account["id"].as_str().expect("id").to_string();
    fs::write(
        directory.path().join("accounts.json"),
        serde_json::to_vec_pretty(&[account]).expect("json"),
    )
    .expect("accounts.json");
    state
        .secrets()
        .put(&id, &secrets)
        .await
        .expect("secret du compte");
}

async fn link_password_account(directory: &TempDir, state: &Arc<AppState>, host: &str) -> String {
    link_account(
        directory,
        state,
        account("pro", host, "roman@exemple.tld"),
        AccountSecrets::Password {
            password: "secret-en-clair".to_string(),
        },
    )
    .await;
    "pro".to_string()
}

async fn send(
    state: &Arc<AppState>,
    method: &str,
    uri: &str,
    body: Option<Value>,
) -> (StatusCode, Bytes) {
    let mut request = Request::builder()
        .method(method)
        .uri(uri)
        .header("authorization", format!("Bearer {}", state.token()));
    if body.is_some() {
        request = request.header("content-type", "application/json");
    }
    let request = request
        .body(match body {
            Some(value) => Body::from(serde_json::to_vec(&value).expect("corps")),
            None => Body::empty(),
        })
        .expect("requête");
    let response = app(state.clone())
        .oneshot(request)
        .await
        .expect("le routeur répond");
    let status = response.status();
    let body = axum::body::to_bytes(response.into_body(), 1 << 20)
        .await
        .expect("corps de la réponse");
    (status, body)
}

async fn get(state: &Arc<AppState>, uri: &str) -> (StatusCode, Bytes) {
    send(state, "GET", uri, None).await
}

fn json(body: &Bytes) -> Value {
    serde_json::from_slice(body).expect("JSON")
}

fn text(body: &Bytes) -> String {
    String::from_utf8_lossy(body).to_string()
}

#[tokio::test]
async fn the_info_of_a_password_account_is_read() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = get(&state, "/api/accounts/pro/zimbra/info").await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    let info = json(&body);
    assert_eq!(info["name"], "roman@exemple.tld");
    assert_eq!(info["id"], "7f2c");
    assert_eq!(info["version"], "9.0.0_GA_4642");
    let text = text(&body);
    assert!(!text.contains("jeton-1"), "{text}");
    assert!(!text.contains("secret-en-clair"), "{text}");
}

#[tokio::test]
async fn an_oauth_account_has_no_zimbra_info() {
    let (directory, state) = state().await;
    link_account(
        &directory,
        &state,
        oauth_account("gmail", "roman@gmail.com"),
        AccountSecrets::OAuth2 {
            client_secret: "secret-client".to_string(),
            refresh_token: "secret-refresh".to_string(),
        },
    )
    .await;

    let (status, body) = get(&state, "/api/accounts/gmail/zimbra/info").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    assert_eq!(json(&body)["kind"], "zimbra");
}

#[tokio::test]
async fn a_refused_login_is_an_authentication_error() {
    let (directory, state) = state().await;
    let zimbra = Zimbra {
        auth: REFUSED_ANSWER,
        ..Zimbra::new()
    };
    let host = serve(zimbra).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = get(&state, "/api/accounts/pro/zimbra/info").await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "corps : {body:?}");
    let error = json(&body);
    assert_eq!(error["kind"], "auth");
    let message = error["error"].as_str().expect("message");
    assert!(message.contains("account.AUTH_FAILED"), "{message}");
    assert!(!message.contains("secret-en-clair"), "{message}");
}

#[tokio::test]
async fn a_refused_call_is_a_soap_gateway_error() {
    let (directory, state) = state().await;
    let zimbra = Zimbra {
        filters: FAILURE_ANSWER,
        ..Zimbra::new()
    };
    let host = serve(zimbra).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = get(&state, "/api/accounts/pro/zimbra/filters").await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "corps : {body:?}");
    let error = json(&body);
    assert_eq!(error["kind"], "soap");
    let message = error["error"].as_str().expect("message");
    assert!(message.starts_with("serveur Zimbra"), "{message}");
    assert!(!message.contains("secret-en-clair"), "{message}");
}

#[tokio::test]
async fn an_unknown_account_has_no_zimbra_info() {
    let (_directory, state) = state().await;
    let (status, body) = get(&state, "/api/accounts/inconnu/zimbra/info").await;
    assert_eq!(status, StatusCode::NOT_FOUND, "corps : {body:?}");
}

#[tokio::test]
async fn the_filters_of_the_account_are_listed() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = get(&state, "/api/accounts/pro/zimbra/filters").await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    let rules = json(&body);
    assert_eq!(rules[0]["name"], "facture");
    assert_eq!(rules[0]["active"], true);
    assert_eq!(rules[0]["condition"], "anyof");
    assert_eq!(rules[0]["read_only"], false);
    assert_eq!(rules[0]["tests"][0]["kind"], "header");
    assert_eq!(rules[0]["tests"][0]["header"], "Subject");
    assert_eq!(rules[0]["tests"][0]["comparison"], "contains");
    assert_eq!(rules[0]["actions"][0]["kind"], "file_into");
    assert_eq!(rules[0]["actions"][0]["folder_path"], "Factures");
    assert_eq!(rules[1]["name"], "alerte");
    assert_eq!(rules[1]["read_only"], true);
    let text = text(&body);
    assert!(!text.contains("jeton-1"), "{text}");
}

#[tokio::test]
async fn a_filter_is_added_to_the_server_list() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/filters",
        Some(json!({
            "action": "add",
            "rule": {
                "name": "dossier",
                "active": true,
                "condition": "allof",
                "tests": [{ "kind": "address", "header": "from", "part": "domain",
                            "comparison": "notis", "value": "exemple.tld" }],
                "actions": [{ "kind": "file_into", "folder_path": "Archive" }],
                "read_only": false,
            },
        })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "corps : {body:?}");

    let requests = zimbra.requests();
    let sent = requests
        .iter()
        .find_map(|request| request["Body"].get("ModifyFilterRulesRequest"))
        .expect("ModifyFilterRules");
    assert_eq!(sent["_jsns"], "urn:zimbraMail");
    let rules = sent["filterRules"].as_array().expect("filterRules");
    assert_eq!(rules.len(), 3, "{sent}");
    assert_eq!(rules[0]["filterRule"][0]["name"], "facture");
    let added = &rules[2]["filterRule"][0];
    assert_eq!(added["name"], "dossier");
    assert_eq!(added["filterTests"][0]["condition"], "allof");
    assert_eq!(
        added["filterTests"][0]["addressTest"][0]["stringComparison"],
        "is"
    );
    assert_eq!(added["filterTests"][0]["addressTest"][0]["negative"], true);
    assert_eq!(
        added["filterActions"][0]["actionFileInto"][0]["folderPath"],
        "Archive"
    );
    assert!(!sent.to_string().contains("secret-en-clair"));
}

#[tokio::test]
async fn a_filter_is_deleted_from_the_server_list() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/filters",
        Some(json!({ "action": "delete", "rule": { "name": "facture" } })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "corps : {body:?}");

    let requests = zimbra.requests();
    let sent = requests
        .iter()
        .find_map(|request| request["Body"].get("ModifyFilterRulesRequest"))
        .expect("ModifyFilterRules");
    let rules = sent["filterRules"].as_array().expect("filterRules");
    assert_eq!(rules.len(), 1, "{sent}");
    assert_eq!(rules[0]["filterRule"][0]["name"], "alerte");
}

#[tokio::test]
async fn an_advanced_filter_is_never_rewritten() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/filters",
        Some(json!({
            "action": "modify",
            "rule": {
                "name": "alerte",
                "active": false,
                "condition": "allof",
                "tests": [{ "kind": "size", "comparison": "over", "size": "1M" }],
                "actions": [{ "kind": "keep" }],
            },
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    let error = json(&body);
    assert_eq!(error["kind"], "zimbra");
    assert!(error["error"].as_str().expect("message").contains("Zimbra"));
    assert!(zimbra
        .requests()
        .iter()
        .all(|request| request["Body"].get("ModifyFilterRulesRequest").is_none()));
}

#[tokio::test]
async fn an_unknown_filter_is_not_found() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/filters",
        Some(json!({ "action": "delete", "rule": { "name": "fantôme" } })),
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND, "corps : {body:?}");
    assert_eq!(json(&body)["kind"], "zimbra");
}

#[tokio::test]
async fn a_filter_without_condition_is_refused() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/filters",
        Some(json!({
            "action": "add",
            "rule": {
                "name": "vide",
                "active": true,
                "condition": "anyof",
                "tests": [],
                "actions": [{ "kind": "keep" }],
            },
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    let message = json(&body)["error"].as_str().expect("message").to_string();
    assert!(message.contains("aucune condition"), "{message}");
}

#[tokio::test]
async fn the_vacation_answer_of_the_account_is_read() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = get(&state, "/api/accounts/pro/zimbra/vacation").await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    let vacation = json(&body);
    assert_eq!(vacation["enabled"], true);
    assert_eq!(vacation["message"], "Absent jusqu'à lundi.");
    assert_eq!(vacation["from"], "2026-01-01");
    assert_eq!(vacation["until"], Value::Null);
    let requests = zimbra.requests();
    let asked = requests
        .iter()
        .find_map(|request| request["Body"].get("GetPrefsRequest"))
        .expect("GetPrefs");
    assert_eq!(
        asked["pref"][3]["name"], "zimbraPrefOutOfOfficeUntilDate",
        "{asked}"
    );
}

#[tokio::test]
async fn the_vacation_answer_is_saved_with_zimbra_dates() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "PUT",
        "/api/accounts/pro/zimbra/vacation",
        Some(json!({
            "enabled": true,
            "message": "De retour lundi.",
            "from": "2026-01-01",
            "until": "2026-01-15",
        })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT, "corps : {body:?}");

    let requests = zimbra.requests();
    let attrs = requests
        .iter()
        .find_map(|request| request["Body"].get("ModifyPrefsRequest"))
        .map(|request| &request["_attrs"])
        .expect("ModifyPrefs");
    assert_eq!(attrs["zimbraPrefOutOfOfficeReplyEnabled"], "TRUE");
    assert_eq!(attrs["zimbraPrefOutOfOfficeReply"], "De retour lundi.");
    assert_eq!(attrs["zimbraPrefOutOfOfficeFromDate"], "20260101000000Z");
    assert_eq!(attrs["zimbraPrefOutOfOfficeUntilDate"], "20260115235959Z");
}

#[tokio::test]
async fn a_vacation_answer_with_a_broken_date_is_refused() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "PUT",
        "/api/accounts/pro/zimbra/vacation",
        Some(json!({
            "enabled": true,
            "message": "Absent.",
            "from": "01/01/2026",
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    let message = json(&body)["error"].as_str().expect("message").to_string();
    assert!(message.contains("AAAA-MM-JJ"), "{message}");
    assert!(zimbra
        .requests()
        .iter()
        .all(|request| request["Body"].get("ModifyPrefsRequest").is_none()));
}

#[tokio::test]
async fn an_oauth_account_has_no_filters() {
    let (directory, state) = state().await;
    link_account(
        &directory,
        &state,
        oauth_account("gmail", "roman@gmail.com"),
        AccountSecrets::OAuth2 {
            client_secret: "secret-client".to_string(),
            refresh_token: "secret-refresh".to_string(),
        },
    )
    .await;

    let (status, body) = get(&state, "/api/accounts/gmail/zimbra/filters").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    assert_eq!(json(&body)["kind"], "zimbra");
}

/// Un message du store : Zimbra ne le retrouve que par son `Message-ID`.
fn stored_message(account: &str, uid: u32, message_id: Option<&str>) -> Message {
    Message {
        account_id: account.to_string(),
        folder_path: "INBOX".to_string(),
        uid,
        uidvalidity: 1,
        thread_id: format!("t{uid}"),
        message_id: message_id.map(str::to_string),
        in_reply_to: None,
        references: Vec::new(),
        from: Address {
            name: Some("Camille".to_string()),
            email: "camille@exemple.tld".to_string(),
        },
        to: vec![Address {
            name: Some("Roman".to_string()),
            email: "roman@exemple.tld".to_string(),
        }],
        cc: Vec::new(),
        subject: "Planning".to_string(),
        date: chrono::TimeZone::with_ymd_and_hms(&chrono::Utc, 2026, 11, 20, 10, 0, 0).single(),
        flags: Flags::default(),
        size: 10,
        pgp: PgpState::None,
        pgp_detail: None,
        preview: "aperçu".to_string(),
        body_text: None,
        body_html: None,
        spam_score: None,
        spam_action: None,
        spam_symbols: Vec::new(),
        attachments: Vec::new(),
    }
}

async fn link_account_with_message(
    directory: &TempDir,
    state: &Arc<AppState>,
    host: &str,
    uid: u32,
    message_id: Option<&str>,
) {
    link_password_account(directory, state, host).await;
    state
        .store()
        .upsert_account("pro", "Pro", "roman@exemple.tld")
        .expect("compte indexé");
    state
        .store()
        .upsert_message(&stored_message("pro", uid, message_id))
        .expect("message indexé");
}

#[tokio::test]
async fn the_tags_of_the_account_are_listed() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = get(&state, "/api/accounts/pro/zimbra/tags").await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    let tags = json(&body);
    assert_eq!(tags[0]["id"], "1");
    assert_eq!(tags[0]["name"], "Travail");
    assert_eq!(tags[0]["color"], 5);
    assert_eq!(tags[0]["count"], 3);
    assert_eq!(tags[1]["color"], 0);
    assert!(tags[1].get("count").is_none(), "{tags}");
}

#[tokio::test]
async fn a_tag_is_created_renamed_and_deleted_on_the_server() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/tags",
        Some(json!({ "name": " Projet ", "color": 3 })),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "corps : {body:?}");
    assert_eq!(json(&body)["id"], "9");

    let (status, _) = send(
        &state,
        "PATCH",
        "/api/accounts/pro/zimbra/tags/9",
        Some(json!({ "name": "Projet 2026", "color": 6 })),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let (status, _) = send(&state, "DELETE", "/api/accounts/pro/zimbra/tags/9", None).await;
    assert_eq!(status, StatusCode::NO_CONTENT);

    let requests = zimbra.requests();
    let created = requests
        .iter()
        .find_map(|request| request["Body"].get("CreateTagRequest"))
        .expect("CreateTag");
    assert_eq!(created["tag"], json!({ "name": "Projet", "color": 3 }));
    let actions: Vec<&Value> = requests
        .iter()
        .filter_map(|request| request["Body"].get("TagActionRequest"))
        .map(|request| &request["action"])
        .collect();
    assert_eq!(
        actions,
        vec![
            &json!({ "op": "update", "id": "9", "name": "Projet 2026", "color": 6 }),
            &json!({ "op": "delete", "id": "9" }),
        ]
    );
}

#[tokio::test]
async fn a_tag_without_name_or_with_a_wrong_colour_is_refused() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/tags",
        Some(json!({ "name": " ", "color": 2 })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    assert_eq!(json(&body)["kind"], "zimbra");

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/tags",
        Some(json!({ "name": "Trop", "color": 200 })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    assert!(json(&body)["error"]
        .as_str()
        .expect("message")
        .contains("entre 0 et 127"));

    let (status, body) = send(
        &state,
        "PATCH",
        "/api/accounts/pro/zimbra/tags/9",
        Some(json!({})),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    assert!(zimbra
        .requests()
        .iter()
        .all(|request| request["Body"].get("TagActionRequest").is_none()));
}

#[tokio::test]
async fn the_tags_of_a_message_are_read_through_its_message_id() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_account_with_message(&directory, &state, &host, 7, Some("<m7@exemple.tld>")).await;

    let (status, body) = get(
        &state,
        "/api/accounts/pro/zimbra/message-tags?folder=INBOX&uid=7",
    )
    .await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    let tags = json(&body);
    assert_eq!(tags[0]["name"], "Travail");
    assert_eq!(tags[0]["color"], 5);

    let requests = zimbra.requests();
    let search = requests
        .iter()
        .find_map(|request| request["Body"].get("SearchRequest"))
        .expect("Search");
    assert_eq!(search["query"], "msgid:m7@exemple.tld", "{search}");
    assert_eq!(search["limit"], 1);
    let fetched = requests
        .iter()
        .find_map(|request| request["Body"].get("GetMsgRequest"))
        .expect("GetMsg");
    assert_eq!(fetched["m"], json!({ "id": "258", "html": 0 }));
}

#[tokio::test]
async fn a_message_without_message_id_is_an_honest_error() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_account_with_message(&directory, &state, &host, 7, None).await;

    let (status, body) = get(
        &state,
        "/api/accounts/pro/zimbra/message-tags?folder=INBOX&uid=7",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    let error = json(&body);
    assert_eq!(error["kind"], "zimbra");
    assert!(error["error"]
        .as_str()
        .expect("message")
        .contains("Message-ID"));
    assert!(zimbra
        .requests()
        .iter()
        .all(|request| request["Body"].get("SearchRequest").is_none()));
}

#[tokio::test]
async fn a_message_the_server_does_not_know_is_a_gateway_error() {
    let (directory, state) = state().await;
    let zimbra = Zimbra {
        search: EMPTY_SEARCH,
        ..Zimbra::new()
    };
    let host = serve(zimbra).await;
    link_account_with_message(&directory, &state, &host, 7, Some("<m7@exemple.tld>")).await;

    let (status, body) = get(
        &state,
        "/api/accounts/pro/zimbra/message-tags?folder=INBOX&uid=7",
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "corps : {body:?}");
    assert_eq!(json(&body)["kind"], "soap");
}

#[tokio::test]
async fn a_tag_is_posed_then_removed_on_the_message() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_account_with_message(&directory, &state, &host, 7, Some("<m7@exemple.tld>")).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/message-tags",
        Some(json!({ "folder": "INBOX", "uid": 7, "tag_id": "1", "add": true })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    assert_eq!(json(&body)[0]["name"], "Travail");

    let (status, _) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/message-tags",
        Some(json!({ "folder": "INBOX", "uid": 7, "tag_id": "1", "add": false })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let requests = zimbra.requests();
    let actions: Vec<Value> = requests
        .iter()
        .filter_map(|request| request["Body"].get("MsgActionRequest"))
        .map(|request| request["action"].clone())
        .collect();
    assert_eq!(
        actions,
        vec![
            json!({ "op": "tag", "id": "258", "tag": "1" }),
            json!({ "op": "!tag", "id": "258", "tag": "1" }),
        ]
    );
}

#[tokio::test]
async fn the_company_address_book_answers_a_search() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = get(&state, "/api/accounts/pro/zimbra/gal?q=sup&limit=5").await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    let entries = json(&body);
    assert_eq!(entries[0]["email"], "roman@exemple.tld");
    assert_eq!(entries[0]["name"], "Roman FELDEN");
    assert_eq!(entries[0]["kind"], "contact");
    assert_eq!(entries[1]["kind"], "group");
    assert_eq!(entries[1]["email"], "support@exemple.tld");

    let requests = zimbra.requests();
    let asked = requests
        .iter()
        .find_map(|request| request["Body"].get("AutoCompleteGalRequest"))
        .expect("AutoCompleteGal");
    assert_eq!(asked["name"], "sup");
    assert_eq!(asked["type"], "all");
    assert_eq!(asked["limit"], 5);
}

#[tokio::test]
async fn the_company_address_book_skips_an_empty_search() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = get(&state, "/api/accounts/pro/zimbra/gal?q=%20&limit=5").await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    assert_eq!(json(&body), json!([]));
    assert!(zimbra
        .requests()
        .iter()
        .all(|request| request["Body"].get("AutoCompleteGalRequest").is_none()));
}

#[tokio::test]
async fn an_oauth_account_has_no_tags_nor_gal() {
    let (directory, state) = state().await;
    link_account(
        &directory,
        &state,
        oauth_account("gmail", "roman@gmail.com"),
        AccountSecrets::OAuth2 {
            client_secret: "secret-client".to_string(),
            refresh_token: "secret-refresh".to_string(),
        },
    )
    .await;

    let (status, body) = get(&state, "/api/accounts/gmail/zimbra/tags").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    assert_eq!(json(&body)["kind"], "zimbra");

    let (status, body) = get(&state, "/api/accounts/gmail/zimbra/gal?q=rom").await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    assert_eq!(json(&body)["kind"], "zimbra");
}

async fn link_account_with_host(directory: &TempDir, state: &Arc<AppState>, host: &str) -> String {
    link_password_account(directory, state, host).await
}

#[tokio::test]
async fn the_free_busy_of_the_guests_is_read() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_password_account(&directory, &state, &host).await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/pro/zimbra/freebusy",
        Some(json!({
            "emails": ["Camille <camille@exemple.tld>", "CAMILLE@exemple.tld", "pas-une-adresse", "support@exemple.tld"],
            "from": 1767225600000i64,
            "to": 1767236400000i64,
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "corps : {body:?}");
    let users = json(&body);
    assert_eq!(users.as_array().expect("liste").len(), 2);
    assert_eq!(users[0]["email"], "camille@exemple.tld");
    assert_eq!(users[0]["slots"][0]["status"], "busy");
    assert_eq!(users[0]["slots"][1]["status"], "tentative");
    assert_eq!(users[1]["slots"][0]["status"], "out");

    let requests = zimbra.requests();
    let asked = requests
        .iter()
        .find_map(|request| request["Body"].get("GetFreeBusyRequest"))
        .expect("GetFreeBusy");
    assert_eq!(asked["s"], 1767225600000i64);
    assert_eq!(asked["e"], 1767236400000i64);
    assert_eq!(
        asked["usr"],
        json!([{ "name": "camille@exemple.tld" }, { "name": "support@exemple.tld" }])
    );
}

#[tokio::test]
async fn a_free_busy_window_is_validated() {
    let (directory, state) = state().await;
    let zimbra = Zimbra::new();
    let host = serve(zimbra.clone()).await;
    link_account_with_host(&directory, &state, &host).await;

    for (payload, expected) in [
        (json!({ "emails": [], "from": 1, "to": 2 }), "aucun invité"),
        (
            json!({ "emails": ["camille@exemple.tld"], "from": 10, "to": 10 }),
            "précède son début",
        ),
        (
            json!({
                "emails": ["camille@exemple.tld"],
                "from": 1767225600000i64,
                "to": 1767225600000i64 + 32 * 24 * 60 * 60 * 1000,
            }),
            "31 jours",
        ),
        (
            json!({
                "emails": ["camille@exemple.tld"],
                "from": i64::MIN,
                "to": i64::MAX,
            }),
            "31 jours",
        ),
    ] {
        let (status, body) = send(
            &state,
            "POST",
            "/api/accounts/pro/zimbra/freebusy",
            Some(payload),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
        let error = json(&body);
        assert_eq!(error["kind"], "zimbra");
        assert!(
            error["error"].as_str().expect("message").contains(expected),
            "{error}"
        );
    }
    assert!(zimbra
        .requests()
        .iter()
        .all(|request| request["Body"].get("GetFreeBusyRequest").is_none()));
}

#[tokio::test]
async fn an_oauth_account_has_no_free_busy() {
    let (directory, state) = state().await;
    link_account(
        &directory,
        &state,
        oauth_account("gmail", "roman@gmail.com"),
        AccountSecrets::OAuth2 {
            client_secret: "secret-client".to_string(),
            refresh_token: "secret-refresh".to_string(),
        },
    )
    .await;

    let (status, body) = send(
        &state,
        "POST",
        "/api/accounts/gmail/zimbra/freebusy",
        Some(json!({
            "emails": ["camille@exemple.tld"],
            "from": 1767225600000i64,
            "to": 1767236400000i64,
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "corps : {body:?}");
    assert_eq!(json(&body)["kind"], "zimbra");
}
