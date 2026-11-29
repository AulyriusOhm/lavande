//! Outillage des tests IA : un état serveur temporaire, un vrai fournisseur LLM
//! pointé sur un faux endpoint compatible OpenAI, une réserve d'extractions en
//! mémoire et les mails/décisions d'exemple des tests du front.

#![allow(dead_code)]

use std::collections::HashMap;
use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use axum::extract::State as AxumState;
use axum::http::StatusCode;
use axum::routing::post;
use axum::{Json, Router};
use chrono::{DateTime, Local, TimeZone};
use lavande_mail::tls::TlsOptions;
use lavande_mail::MailDecision;
use lavande_mail_api::decision::DecisionThresholds;
use lavande_mail_api::discovery::DiscoveryEndpoints;
use lavande_mail_api::llm::{self, LlmConfig, LlmProvider};
use lavande_mail_api::secrets::SecretBackend;
use lavande_mail_api::state::AppState;
use lavande_server::ai::{LlmExtraction, LlmExtractionStore, SummaryMailInput};
use serde_json::{json, Value};
use tempfile::TempDir;

/// Ce que le faux endpoint répond : un texte d'assistant, ou un échec HTTP.
#[derive(Clone, Debug)]
pub enum Reply {
    Text(String),
    Failure,
}

/// Un appel reçu par le faux endpoint : les deux messages du dialogue.
#[derive(Clone, Debug)]
pub struct Call {
    pub system: String,
    pub user: String,
}

impl Call {
    pub fn body(&self) -> String {
        format!("{}\n{}", self.system, self.user)
    }
}

/// Faux endpoint OpenAI : la dernière réponse de la file se répète, comme le
/// `mockResolvedValueOnce` des tests vitest.
/// État partagé du faux endpoint : appels reçus, journal d'ordre, réponses en file.
type MockState = (
    Arc<Mutex<Vec<Call>>>,
    Arc<Mutex<Vec<String>>>,
    Arc<Mutex<VecDeque<Reply>>>,
);

pub struct MockLlm {
    pub url: String,
    calls: Arc<Mutex<Vec<Call>>>,
    log: Arc<Mutex<Vec<String>>>,
}

impl MockLlm {
    pub fn calls(&self) -> Vec<Call> {
        self.calls.lock().unwrap().clone()
    }

    /// Nombre d'appels reçus, pour vérifier qu'un repli n'a rien envoyé.
    pub fn call_count(&self) -> usize {
        self.calls.lock().unwrap().len()
    }

    pub fn log(&self) -> Arc<Mutex<Vec<String>>> {
        Arc::clone(&self.log)
    }
}

/// Démarre le faux endpoint en boucle locale et rend son URL `/v1`.
pub async fn start_mock(replies: Vec<Reply>) -> MockLlm {
    let calls = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::new(Mutex::new(Vec::new()));
    let queue = Arc::new(Mutex::new(VecDeque::from(replies)));
    let router = Router::new()
        .route(
            "/v1/chat/completions",
            post(
                |AxumState((calls, log, queue)): AxumState<MockState>,
                 Json(body): Json<Value>| async move {
                    let message = |role: &str| {
                        body["messages"]
                            .as_array()
                            .and_then(|messages| {
                                messages
                                    .iter()
                                    .find(|message| message["role"] == role)
                                    .and_then(|message| message["content"].as_str())
                            })
                            .unwrap_or_default()
                            .to_string()
                    };
                    calls.lock().unwrap().push(Call {
                        system: message("system"),
                        user: message("user"),
                    });
                    log.lock().unwrap().push("appel".to_string());
                    let reply = {
                        let mut queue = queue.lock().unwrap();
                        match queue.len() {
                            0 => Reply::Text(String::new()),
                            1 => queue.front().cloned().unwrap(),
                            _ => queue.pop_front().unwrap(),
                        }
                    };
                    match reply {
                        Reply::Text(content) => (
                            StatusCode::OK,
                            Json(json!({ "choices": [{ "message": { "role": "assistant", "content": content } }] })),
                        ),
                        Reply::Failure => (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({ "error": { "message": "modèle indisponible" } })),
                        ),
                    }
                },
            ),
        )
        .with_state((Arc::clone(&calls), Arc::clone(&log), queue));

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind du faux endpoint");
    let address = listener.local_addr().expect("adresse locale");
    tokio::spawn(async move {
        let _ = axum::serve(listener, router).await;
    });
    MockLlm {
        url: format!("http://{address}/v1"),
        calls,
        log,
    }
}

/// État serveur isolé, sans configuration LLM : le cas « aucun modèle ».
pub async fn state() -> (TempDir, Arc<AppState>) {
    let dir = TempDir::new().expect("répertoire temporaire");
    let state = Arc::new(
        AppState::open_with(
            dir.path(),
            TlsOptions::default(),
            DiscoveryEndpoints::default(),
            SecretBackend::File,
        )
        .await
        .expect("ouverture de l'état"),
    );
    (dir, state)
}

/// État serveur dont le fournisseur LLM pointe sur le faux endpoint, clé au coffre.
pub async fn state_with_llm(mock: &MockLlm) -> (TempDir, Arc<AppState>) {
    let (dir, state) = state().await;
    llm::save_config(
        state.llm_path(),
        &LlmConfig {
            endpoint: mock.url.clone(),
            model: "modele".to_string(),
            provider: LlmProvider::Custom,
            copilot_client_id: None,
        },
    )
    .expect("écriture de llm.json");
    llm::set_api_key(&state, "sk-test")
        .await
        .expect("clé au coffre");
    (dir, state)
}

/// Réserve d'extractions LLM en mémoire : l'équivalent de `createMemoryDecisionDb`.
#[derive(Default)]
pub struct MemoryStore {
    entries: Mutex<HashMap<String, LlmExtraction>>,
}

impl LlmExtractionStore for MemoryStore {
    fn get(&self, mail_key: &str) -> Option<LlmExtraction> {
        self.entries.lock().unwrap().get(mail_key).cloned()
    }

    fn put_all(&self, entries: &[LlmExtraction]) {
        let mut store = self.entries.lock().unwrap();
        for entry in entries {
            store.insert(entry.mail_key.clone(), entry.clone());
        }
    }
}

const SNIPPET: &str = "Bonjour, peux-tu valider la v3 avant vendredi ?";

/// Mail d'exemple, comme le `mail()` des tests du front.
pub fn mail(id: &str, timestamp: i64) -> SummaryMailInput {
    SummaryMailInput {
        id: id.to_string(),
        from: "Camille".to_string(),
        email: None,
        subject: format!("Sujet {id}"),
        snippet: SNIPPET.to_string(),
        timestamp,
        message_id: None,
        source: None,
        has_auth_link: None,
        unread: false,
    }
}

pub fn mail_with(
    id: &str,
    timestamp: i64,
    from: &str,
    subject: &str,
    snippet: &str,
) -> SummaryMailInput {
    SummaryMailInput {
        from: from.to_string(),
        subject: subject.to_string(),
        snippet: snippet.to_string(),
        ..mail(id, timestamp)
    }
}

/// 5 janvier 2026, `hour`:30 — le `at()` des tests du front.
pub fn at(hour: u32) -> DateTime<Local> {
    Local
        .with_ymd_and_hms(2026, 1, 5, hour, 30, 0)
        .single()
        .expect("date locale")
}

pub const HOUR_MS: i64 = 3_600_000;

/// Briefing JSON du modèle, surchargeable champ par champ.
pub fn briefing(overrides: Value) -> Value {
    let mut base = json!({
        "accroche": "Deux mails, une action attendue.",
        "actions": [{ "mailId": "1", "raison": "Valider la v3", "echeance": "2026-01-06" }],
        "infos": [{ "mailId": "2", "raison": "Compte rendu à lire" }],
        "notifications": [],
        "taches": [{ "titre": "Valider la v3", "echeance": "2026-01-06", "de": "Camille", "mailId": "1" }],
    });
    if let (Value::Object(base), Value::Object(overrides)) = (&mut base, overrides) {
        for (key, value) in overrides {
            base.insert(key, value);
        }
    }
    base
}

/// Décision Système 1 d'exemple, à ajuster champ par champ.
pub fn decision(uid: u32) -> MailDecision {
    MailDecision {
        account_id: "perso".to_string(),
        folder_path: "INBOX".to_string(),
        uid,
        message_id: Some(format!("<{uid}@x>")),
        content_hash: format!("h{uid}"),
        schema_version: 1,
        model: "mammoth-1".to_string(),
        description: None,
        category: "important".to_string(),
        category_conf: 0.9,
        category_probs: HashMap::new(),
        urgency: 2.0,
        needs_reply: 0.8,
        has_task: 0.8,
        has_event: 0.1,
        security: "safe".to_string(),
        security_conf: 0.99,
        cleanup_score: 0.1,
        assignee: None,
        assignee_conf: None,
        totp_code: None,
        totp_service: None,
        suggested_folder: None,
        suggested_folder_conf: None,
        decided_at: 1_731_000_000,
        source: "local".to_string(),
    }
}

/// Seuils du preset « équilibré », seuls utilisés par les tests du front.
pub fn thresholds() -> DecisionThresholds {
    DecisionThresholds::default()
}
