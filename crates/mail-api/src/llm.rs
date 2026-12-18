//! Fournisseur LLM côté serveur (`llm.json`) et chat multi-fournisseurs : la
//! clé API vit dans le coffre de secrets (`ai:llm`), jamais dans le fichier ni
//! dans une réponse HTTP. Même mécanique que `decision.rs` ; le fournisseur
//! `copilot` reste servi par le proxy GitHub existant (`copilot::chat`).
//!
//! `ready` est le miroir de `llmReady` du front : un modèle choisi, et de quoi
//! l'appeler — compte Copilot connecté, ou endpoint + clé API.

use std::fs;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::copilot::{self, ChatRequest};
use crate::error::ApiError;
use crate::oauth_flow::token;
use crate::private_file;
use crate::secrets::AccountSecrets;
use crate::state::AppState;
use crate::vertex;

pub const CONFIG_FILE: &str = "llm.json";
pub const SECRET_ID: &str = "ai:llm";
/// Endpoint par défaut du fournisseur `openai` : même valeur que le front,
/// appliquée quand le réglage est resté vide.
pub const OPENAI_ENDPOINT: &str = "https://api.openai.com/v1";

const CHAT_TIMEOUT: Duration = Duration::from_secs(120);
const PROBE_TIMEOUT: Duration = Duration::from_secs(20);
const MODELS_TIMEOUT: Duration = Duration::from_secs(15);
const PROBE_SYSTEM: &str = "Tu vérifies une configuration. Réponds uniquement « OK ».";
const PROBE_USER: &str = "Réponds OK";
/// Endpoint qui refuse les requêtes sans `x-opencode-session`
/// (MissingSessionID) ; les autres endpoints compatibles OpenAI l'ignorent.
const OPENCODE_HOST: &str = "opencode.ai";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum LlmProvider {
    /// Endpoint compatible OpenAI quelconque, clé saisie dans les réglages.
    #[default]
    Custom,
    /// `api.openai.com`, endpoint déduit quand le réglage est vide.
    Openai,
    /// Abonnement GitHub Copilot, servi par le proxy du démon.
    Copilot,
    /// Google Cloud Vertex AI (clé API Express Mode ou compte de service JSON).
    Vertex,
}

/// Réglages publics du fournisseur : tout sauf la clé API.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfig {
    #[serde(default)]
    pub endpoint: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub provider: LlmProvider,
    /// Client ID GitHub Copilot propre à l'utilisateur ; absent = celui du démon.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub copilot_client_id: Option<String>,
    /// Projet Google Cloud Vertex AI (optionnel : absent = Express Mode global).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertex_project: Option<String>,
    /// Région Vertex AI (optionnelle : défaut `global`, ex. `europe-west1`, `us-central1`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vertex_location: Option<String>,
}

impl LlmConfig {
    /// Endpoint réellement appelé pour le fournisseur demandé : celui du
    /// fichier, ou `api.openai.com` pour `openai` laissé vide.
    pub fn endpoint_url_for(&self, provider: LlmProvider) -> String {
        let endpoint = self.endpoint.trim().trim_end_matches('/');
        if endpoint.is_empty() && provider == LlmProvider::Openai {
            return OPENAI_ENDPOINT.to_string();
        }
        endpoint.to_string()
    }

    /// Endpoint du fournisseur enregistré dans le fichier.
    pub fn endpoint_url(&self) -> String {
        self.endpoint_url_for(self.provider)
    }

    pub fn normalized(mut self) -> Self {
        self.endpoint = self.endpoint.trim().trim_end_matches('/').to_string();
        self.model = self.model.trim().to_string();
        self.copilot_client_id = self
            .copilot_client_id
            .map(|client_id| client_id.trim().to_string())
            .filter(|client_id| !client_id.is_empty());
        self.vertex_project = self
            .vertex_project
            .map(|project| project.trim().to_string())
            .filter(|project| !project.is_empty());
        self.vertex_location = self
            .vertex_location
            .map(|loc| loc.trim().to_string())
            .filter(|loc| !loc.is_empty());
        self
    }

    /// Miroir de `llmReady` : le fournisseur `openai` suit la même règle que
    /// `custom` — endpoint renseigné et clé présente ; `vertex` déduit son URL
    /// depuis Express Mode ou projet + région.
    pub fn is_ready(&self, has_api_key: bool, copilot_connected: bool) -> bool {
        if self.model.trim().is_empty() {
            return false;
        }
        match self.provider {
            LlmProvider::Copilot => copilot_connected,
            LlmProvider::Vertex => has_api_key,
            _ => !self.endpoint.trim().is_empty() && has_api_key,
        }
    }
}

/// Vue publique renvoyée au front : jamais la clé API, seulement un booléen.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct PublicLlmConfig {
    pub config: LlmConfig,
    pub has_api_key: bool,
    pub ready: bool,
}

/// Mise à jour depuis les réglages : la clé API (si fournie) part dans le coffre.
#[derive(Clone, Debug, Deserialize)]
pub struct UpdateLlmConfig {
    pub config: LlmConfig,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
}

/// Corps de `/api/ai/chat` : accepte `messages` (forme brute OpenAI) ou `system` + `user`.
#[derive(Clone, Debug, Default, Deserialize)]
pub struct LlmChatRequest {
    #[serde(default)]
    pub messages: Vec<Value>,
    #[serde(default)]
    pub system: Option<String>,
    #[serde(default)]
    pub user: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub provider: Option<LlmProvider>,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub tools: Option<Vec<Value>>,
    #[serde(default)]
    pub tool_choice: Option<Value>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct LlmModel {
    pub id: String,
    pub name: String,
}

/// Un échec d'appel est rapporté ici (`ok: false` + `error`) : tester une
/// configuration ne doit pas se solder par une erreur HTTP.
#[derive(Clone, Debug, Serialize)]
pub struct ProbeResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub latency_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn read(path: &Path) -> Result<Option<LlmConfig>, ApiError> {
    match fs::read(path) {
        Ok(bytes) => {
            let config: LlmConfig = serde_json::from_slice(&bytes).map_err(|error| {
                ApiError::internal("llm", format!("{} est illisible : {error}", path.display()))
            })?;
            Ok(Some(config.normalized()))
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(ApiError::internal(
            "llm",
            format!("lecture de {} : {error}", path.display()),
        )),
    }
}

/// Config telle qu'écrite, `None` tant que `llm.json` n'existe pas (fallback sur Copilot).
fn saved(state: &AppState) -> Result<Option<LlmConfig>, ApiError> {
    read(state.llm_path())
}

pub async fn load_config(state: &AppState) -> Result<LlmConfig, ApiError> {
    Ok(saved(state)?.unwrap_or_default())
}

pub fn save_config(path: &Path, config: &LlmConfig) -> Result<(), ApiError> {
    let bytes = serde_json::to_vec_pretty(config).map_err(|error| {
        ApiError::internal("llm", format!("sérialisation de la config LLM : {error}"))
    })?;
    private_file::write_private(path, &bytes)
}

/// Clé API du fournisseur, `None` si le coffre n'en détient pas : vide et
/// absente sont équivalentes côté front.
pub async fn api_key(state: &AppState) -> Result<Option<String>, ApiError> {
    match state.secrets().get(SECRET_ID).await? {
        Some(AccountSecrets::AiLlm { api_key }) => {
            let trimmed = api_key.trim().to_string();
            Ok((!trimmed.is_empty()).then_some(trimmed))
        }
        Some(_) => Err(ApiError::internal(
            "llm",
            "secret LLM incompatible : clé API attendue",
        )),
        None => Ok(None),
    }
}

pub async fn set_api_key(state: &AppState, api_key: &str) -> Result<(), ApiError> {
    state
        .secrets()
        .put(
            SECRET_ID,
            &AccountSecrets::AiLlm {
                api_key: api_key.trim().to_string(),
            },
        )
        .await
}

pub async fn remove_api_key(state: &AppState) -> Result<(), ApiError> {
    state.secrets().delete(SECRET_ID).await
}

/// Vue publique d'une config déjà enregistrée : la clé n'est interrogée que
/// pour son existence, la connexion Copilot que pour `ready`.
pub async fn public_config(
    state: &AppState,
    config: LlmConfig,
) -> Result<PublicLlmConfig, ApiError> {
    let has_api_key = api_key(state).await?.is_some();
    let copilot_connected = state.copilot_tokens().await?.is_some();
    let ready = config.is_ready(has_api_key, copilot_connected);
    Ok(PublicLlmConfig {
        config,
        has_api_key,
        ready,
    })
}

/// Compose le dialogue OpenAI : `messages` bruts s'ils sont fournis, sinon
/// `system` puis `user`.
fn build_messages(request: &LlmChatRequest) -> Vec<Value> {
    if !request.messages.is_empty() {
        return request.messages.clone();
    }
    let mut messages = Vec::new();
    if let Some(system) = request
        .system
        .as_deref()
        .map(str::trim)
        .filter(|system| !system.is_empty())
    {
        messages.push(json!({ "role": "system", "content": system }));
    }
    if let Some(user) = request
        .user
        .as_deref()
        .map(str::trim)
        .filter(|user| !user.is_empty())
    {
        messages.push(json!({ "role": "user", "content": user }));
    }
    messages
}

fn chat_body(
    model: &str,
    messages: Vec<Value>,
    temperature: Option<f64>,
    max_tokens: Option<u32>,
    tools: Option<Vec<Value>>,
    tool_choice: Option<Value>,
) -> Value {
    let mut body = json!({ "model": model, "messages": messages });
    if let Some(temperature) = temperature {
        body["temperature"] = json!(temperature);
    }
    if let Some(max_tokens) = max_tokens {
        body["max_tokens"] = json!(max_tokens);
    }
    if let Some(tools) = tools.filter(|list| !list.is_empty()) {
        body["tools"] = json!(tools);
        if let Some(tool_choice) = tool_choice {
            body["tool_choice"] = tool_choice;
        }
    }
    body
}

/// Endpoint qui exige `x-opencode-session` : comparaison sur l'hôte seul, ni le
/// chemin ni un domaine qui se contenterait du suffixe.
fn needs_opencode_session(endpoint: &str) -> bool {
    let after_scheme = endpoint
        .split_once("://")
        .map_or(endpoint, |(_, rest)| rest);
    let authority = after_scheme
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default();
    let host = authority
        .rsplit_once('@')
        .map_or(authority, |(_, host)| host)
        .split(':')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    host == OPENCODE_HOST || host.ends_with(&format!(".{OPENCODE_HOST}"))
}

/// Identifiant de session réclamé par opencode.ai (jamais validé) : tiré une
/// fois par vie du démon, comme le fait le front.
fn opencode_session() -> &'static str {
    static SESSION: OnceLock<String> = OnceLock::new();
    SESSION.get_or_init(|| format!("lavande-{}", token(6)))
}

fn http_client(state: &AppState, timeout: Duration) -> Result<Client, ApiError> {
    let mut builder = Client::builder().timeout(timeout);
    for pem in &state.tls().extra_roots_pem {
        if let Ok(certificate) = reqwest::Certificate::from_pem(pem) {
            builder = builder.add_root_certificate(certificate);
        }
    }
    builder
        .build()
        .map_err(|error| ApiError::internal("llm", format!("client HTTP : {error}")))
}

/// Modèle demandé : celui du corps, sinon celui du fichier. Vide des deux côtés
/// est une erreur de configuration, pas un défaut silencieux.
fn resolve_model(request: &LlmChatRequest, config: &LlmConfig) -> Result<String, ApiError> {
    request
        .model
        .as_deref()
        .map(str::trim)
        .filter(|model| !model.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let stored = config.model.trim();
            (!stored.is_empty()).then(|| stored.to_string())
        })
        .ok_or_else(|| ApiError::bad_request("llm", "modèle LLM absent (Réglages → IA)"))
}

/// Chat vers `/api/ai/chat` : Copilot par le proxy existant, `custom`/`openai`
/// par un appel OpenAI direct avec l'endpoint et la clé du serveur.
pub async fn chat(state: &AppState, request: LlmChatRequest) -> Result<Value, ApiError> {
    let stored = saved(state)?;
    let provider = match request.provider {
        Some(provider) => provider,
        // Sans `llm.json`, repli sur Copilot par défaut.
        None => stored
            .as_ref()
            .map_or(LlmProvider::Copilot, |config| config.provider),
    };
    reach(
        state,
        &stored.unwrap_or_default(),
        provider,
        request,
        CHAT_TIMEOUT,
    )
    .await
}

/// Test de connexion : un aller-retour minimal, borné. La configuration
/// incomplète est refusée en erreur HTTP, l'échec d'appel est rapporté.
pub async fn probe(state: &AppState) -> Result<ProbeResponse, ApiError> {
    let config = saved(state)?.unwrap_or_default();
    let model = resolve_model(&LlmChatRequest::default(), &config)?;
    if config.provider == LlmProvider::Copilot && state.copilot_tokens().await?.is_none() {
        return Err(ApiError::conflict(
            "copilot",
            "Connecte ton compte GitHub Copilot dans les réglages IA.",
        ));
    }
    let request = LlmChatRequest {
        system: Some(PROBE_SYSTEM.to_string()),
        user: Some(PROBE_USER.to_string()),
        temperature: Some(0.0),
        ..LlmChatRequest::default()
    };
    let started = Instant::now();
    let reached = reach(state, &config, config.provider, request, PROBE_TIMEOUT).await;
    let latency_ms = started.elapsed().as_millis() as u64;
    Ok(match reached {
        Ok(_) => ProbeResponse {
            ok: true,
            model: Some(model),
            latency_ms: Some(latency_ms),
            error: None,
        },
        Err(error) => ProbeResponse {
            ok: false,
            model: Some(model),
            latency_ms: Some(latency_ms),
            error: Some(error.message().to_string()),
        },
    })
}

/// Aiguillage commun au chat et au probe : un seul chemin d'appel, un budget de
/// temps par usage.
async fn reach(
    state: &AppState,
    config: &LlmConfig,
    provider: LlmProvider,
    request: LlmChatRequest,
    timeout: Duration,
) -> Result<Value, ApiError> {
    let messages = build_messages(&request);
    let model = resolve_model(&request, config)?;
    if provider == LlmProvider::Copilot {
        return copilot::chat(
            state,
            ChatRequest {
                model,
                messages,
                temperature: request.temperature,
                tools: request.tools,
                tool_choice: request.tool_choice,
            },
        )
        .await;
    }
    if provider == LlmProvider::Vertex {
        if messages.is_empty() {
            return Err(ApiError::bad_request(
                "llm",
                "aucun message à envoyer au modèle",
            ));
        }
        let secret = api_key(state).await?.ok_or_else(|| {
            ApiError::bad_request(
                "llm",
                "clé API ou compte de service JSON Vertex AI absent (Réglages → IA)",
            )
        })?;
        let client = http_client(state, timeout)?;
        let (auth_name, auth_value) = vertex::auth_header(&client, &secret).await?;
        let inferred_project = vertex::project_id_from_secret(&secret);
        let project = config
            .vertex_project
            .as_deref()
            .or(inferred_project.as_deref());
        let custom_endpoint = if config.provider == LlmProvider::Vertex {
            config.endpoint.as_str()
        } else {
            ""
        };
        let url = vertex::llm_generate_url(
            custom_endpoint,
            project,
            config.vertex_location.as_deref(),
            &model,
        );
        let body = vertex::openai_to_gemini_request(
            &messages,
            request.temperature,
            request.max_tokens,
            request.tools.as_deref(),
            request.tool_choice.as_ref(),
        );
        let response =
            client
                .post(&url)
                .header("content-type", "application/json")
                .header("accept", "application/json")
                .header(auth_name, auth_value)
                .body(serde_json::to_vec(&body).map_err(|error| {
                    ApiError::internal("llm", format!("sérialisation : {error}"))
                })?)
                .send()
                .await
                .map_err(|error| {
                    if error.is_timeout() {
                        ApiError::new(
                            reqwest::StatusCode::GATEWAY_TIMEOUT,
                            "llm",
                            format!(
                                "Vertex AI n'a pas répondu en {} s : réessaie avec une demande \
                             plus courte.",
                                timeout.as_secs().max(1)
                            ),
                        )
                    } else {
                        ApiError::transport("llm", format!("Vertex AI injoignable : {error}"))
                    }
                })?;
        let status = response.status();
        let text = response.text().await.unwrap_or_default();
        if !status.is_success() {
            tracing::warn!(
                status = status.as_u16(),
                body = %text.chars().take(300).collect::<String>(),
                "refus de Vertex AI"
            );
            return Err(refusal(status, &text));
        }
        let raw_gemini: Value = serde_json::from_str(&text).map_err(|error| {
            ApiError::gateway("llm", format!("réponse Vertex AI illisible : {error}"))
        })?;
        let payload = vertex::gemini_to_openai_response(&raw_gemini, &model)?;
        answered(&payload)?;
        return Ok(payload);
    }
    let endpoint = config.endpoint_url_for(provider);
    if endpoint.is_empty() {
        return Err(ApiError::bad_request(
            "llm",
            "endpoint LLM absent (Réglages → IA)",
        ));
    }
    if messages.is_empty() {
        return Err(ApiError::bad_request(
            "llm",
            "aucun message à envoyer au modèle",
        ));
    }
    let key = api_key(state)
        .await?
        .ok_or_else(|| ApiError::bad_request("llm", "clé LLM serveur absente (Réglages → IA)"))?;
    let body = chat_body(
        &model,
        messages,
        request.temperature,
        request.max_tokens,
        request.tools,
        request.tool_choice,
    );
    let mut call = http_client(state, timeout)?
        .post(format!("{endpoint}/chat/completions"))
        .header("content-type", "application/json")
        .header("accept", "application/json")
        .header("authorization", format!("Bearer {key}"));
    if needs_opencode_session(&endpoint) {
        call = call.header("x-opencode-session", opencode_session());
    }
    let response = call
        .body(
            serde_json::to_vec(&body)
                .map_err(|error| ApiError::internal("llm", format!("sérialisation : {error}")))?,
        )
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                ApiError::new(
                    reqwest::StatusCode::GATEWAY_TIMEOUT,
                    "llm",
                    format!(
                        "le fournisseur LLM n'a pas répondu en {} s : réessaie avec une demande \
                         plus courte.",
                        timeout.as_secs().max(1)
                    ),
                )
            } else {
                ApiError::transport("llm", format!("fournisseur LLM injoignable : {error}"))
            }
        })?;
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        tracing::warn!(
            status = status.as_u16(),
            body = %text.chars().take(300).collect::<String>(),
            "refus du fournisseur LLM"
        );
        return Err(refusal(status, &text));
    }
    let payload: Value = serde_json::from_str(&text).map_err(|error| {
        ApiError::gateway("llm", format!("réponse du modèle illisible : {error}"))
    })?;
    answered(&payload)?;
    Ok(payload)
}

fn answered(payload: &Value) -> Result<(), ApiError> {
    if copilot::model_answered(payload) {
        return Ok(());
    }
    Err(ApiError::gateway(
        "llm",
        "réponse du modèle incomplète : aucun message retourné.",
    ))
}

fn refusal(status: reqwest::StatusCode, body: &str) -> ApiError {
    let collapsed = body.split_whitespace().collect::<Vec<_>>().join(" ");
    let detail = collapsed.trim().chars().take(200).collect::<String>();
    let hint = match status.as_u16() {
        401 | 403 => " : vérifie la clé API dans les réglages IA",
        _ => "",
    };
    let suffix = if detail.is_empty() {
        String::new()
    } else {
        format!(" · {detail}")
    };
    ApiError::gateway(
        "llm",
        format!(
            "Le fournisseur LLM a répondu {}{hint}{suffix}",
            status.as_u16()
        ),
    )
}

/// Modèles du fournisseur courant. Un endpoint `custom` injoignable rend une
/// liste vide : la saisie libre du front reste utilisable.
pub async fn models(state: &AppState) -> Result<Vec<LlmModel>, ApiError> {
    let config = saved(state)?.unwrap_or_default();
    if config.provider == LlmProvider::Copilot {
        return Ok(copilot::models(state)
            .await?
            .into_iter()
            .map(|model| LlmModel {
                id: model.id,
                name: model.name,
            })
            .collect());
    }
    if config.provider == LlmProvider::Vertex {
        return Ok(vertex::curated_models());
    }
    let endpoint = config.endpoint_url_for(config.provider);
    if endpoint.is_empty() {
        return Err(ApiError::bad_request(
            "llm",
            "endpoint du modèle requis pour charger la liste",
        ));
    }
    let key = api_key(state).await?.unwrap_or_default();
    let mut call = http_client(state, MODELS_TIMEOUT)?
        .get(format!("{endpoint}/models"))
        .header("accept", "application/json")
        .header("authorization", format!("Bearer {key}"));
    if needs_opencode_session(&endpoint) {
        call = call.header("x-opencode-session", opencode_session());
    }
    let Ok(response) = call.send().await else {
        return Ok(Vec::new());
    };
    let status = response.status();
    let text = response.text().await.unwrap_or_default();
    if !status.is_success() {
        tracing::warn!(
            status = status.as_u16(),
            body = %text.chars().take(300).collect::<String>(),
            "liste des modèles LLM refusée"
        );
        return Ok(Vec::new());
    }
    let Ok(payload) = serde_json::from_str::<Value>(&text) else {
        return Ok(Vec::new());
    };
    let mut listed: Vec<LlmModel> = payload
        .get("data")
        .and_then(Value::as_array)
        .map(|entries| entries.iter().filter_map(model_of).collect())
        .unwrap_or_default();
    listed.sort_by(|left, right| left.id.cmp(&right.id));
    listed.dedup_by(|left, right| left.id == right.id);
    Ok(listed)
}

fn model_of(entry: &Value) -> Option<LlmModel> {
    let (id, name) = copilot::model_fields(entry)?;
    Some(LlmModel {
        id: id.to_string(),
        name: name.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config() -> LlmConfig {
        LlmConfig {
            endpoint: "https://api.exemple.test/v1".to_string(),
            model: "modele-1".to_string(),
            provider: LlmProvider::Custom,
            copilot_client_id: None,
            vertex_project: None,
            vertex_location: None,
        }
    }

    /// Le fournisseur par défaut est `custom`, comme `EMPTY_LLM` côté front.
    #[test]
    fn the_default_provider_is_custom() {
        assert_eq!(LlmConfig::default().provider, LlmProvider::Custom);
        let parsed: LlmConfig =
            serde_json::from_str(r#"{"endpoint":"","model":""}"#).expect("config minimale");
        assert_eq!(parsed.provider, LlmProvider::Custom);
    }

    /// La forme sérialisée est celle du front (camelCase) et ne porte jamais de clé.
    #[test]
    fn the_stored_config_is_camel_case_and_carries_no_key() {
        let mut config = config();
        config.copilot_client_id = Some("Iv1.client".to_string());
        let stored = serde_json::to_string(&config).expect("sérialisation");
        assert!(
            stored.contains("\"copilotClientId\":\"Iv1.client\""),
            "{stored}"
        );
        assert!(!stored.contains("apiKey"), "{stored}");
        assert!(!stored.contains("api_key"), "{stored}");
    }

    #[test]
    fn saving_strips_blanks_trailing_slashes_and_empty_client_id() {
        let normalized = LlmConfig {
            endpoint: "  https://api.exemple.test/v1/  ".to_string(),
            model: " modele-1 ".to_string(),
            provider: LlmProvider::Openai,
            copilot_client_id: Some("   ".to_string()),
            vertex_project: Some("  mon-projet  ".to_string()),
            vertex_location: Some("   ".to_string()),
        }
        .normalized();
        assert_eq!(normalized.endpoint, "https://api.exemple.test/v1");
        assert_eq!(normalized.model, "modele-1");
        assert_eq!(normalized.copilot_client_id, None);
        assert_eq!(normalized.vertex_project.as_deref(), Some("mon-projet"));
        assert_eq!(normalized.vertex_location, None);
    }

    /// `ready` suit `llmReady` : Copilot n'exige que la connexion, custom et
    /// openai exigent endpoint + clé.
    #[test]
    fn ready_mirrors_the_front() {
        let copilot = LlmConfig {
            provider: LlmProvider::Copilot,
            endpoint: String::new(),
            ..config()
        };
        assert!(copilot.is_ready(false, true));
        assert!(!copilot.is_ready(true, false));

        let custom = config();
        assert!(custom.is_ready(true, false));
        assert!(!custom.is_ready(false, true));

        let without_endpoint = LlmConfig {
            endpoint: String::new(),
            ..config()
        };
        assert!(!without_endpoint.is_ready(true, false));

        let without_model = LlmConfig {
            model: String::new(),
            ..config()
        };
        assert!(!without_model.is_ready(true, true));
    }

    /// Seul `openai` déduit son endpoint ; `custom` reste muet, et l'endpoint
    /// déduit n'a pas de barre oblique finale.
    #[test]
    fn only_openai_falls_back_to_the_public_endpoint() {
        let openai = LlmConfig {
            endpoint: "  ".to_string(),
            provider: LlmProvider::Openai,
            ..config()
        };
        assert_eq!(openai.endpoint_url(), OPENAI_ENDPOINT);
        let custom = LlmConfig {
            endpoint: "https://api.exemple.test/v1/".to_string(),
            provider: LlmProvider::Custom,
            ..config()
        };
        assert_eq!(custom.endpoint_url(), "https://api.exemple.test/v1");
    }

    /// L'endpoint suit le fournisseur effectivement demandé : `openai` sur une
    /// config `custom` vide tombe sur `api.openai.com`, pas sur une erreur.
    #[test]
    fn the_endpoint_follows_the_requested_provider() {
        let empty_custom = LlmConfig {
            endpoint: String::new(),
            provider: LlmProvider::Custom,
            ..config()
        };
        assert_eq!(empty_custom.endpoint_url(), "");
        assert_eq!(
            empty_custom.endpoint_url_for(LlmProvider::Openai),
            OPENAI_ENDPOINT
        );
        assert_eq!(empty_custom.endpoint_url_for(LlmProvider::Custom), "");

        let filled_custom = config();
        assert_eq!(
            filled_custom.endpoint_url_for(LlmProvider::Openai),
            "https://api.exemple.test/v1"
        );
    }

    /// `system` + `user` composent le dialogue ; `messages` bruts passent tels quels.
    #[test]
    fn the_dialogue_comes_from_system_and_user_or_from_raw_messages() {
        let composed = build_messages(&LlmChatRequest {
            system: Some("  Tu es bref.  ".to_string()),
            user: Some("Bonjour".to_string()),
            ..LlmChatRequest::default()
        });
        assert_eq!(
            composed,
            vec![
                json!({ "role": "system", "content": "Tu es bref." }),
                json!({ "role": "user", "content": "Bonjour" }),
            ]
        );

        let raw = build_messages(&LlmChatRequest {
            messages: vec![json!({ "role": "user", "content": "déjà formé" })],
            system: Some("ignoré".to_string()),
            user: Some("ignoré".to_string()),
            ..LlmChatRequest::default()
        });
        assert_eq!(
            raw,
            vec![json!({ "role": "user", "content": "déjà formé" })]
        );

        assert!(build_messages(&LlmChatRequest::default()).is_empty());
    }

    #[test]
    fn the_chat_body_is_openai_shaped() {
        let body = chat_body(
            "modele-1",
            vec![json!({ "role": "user", "content": "Bonjour" })],
            Some(0.6),
            Some(256),
            Some(vec![json!({
                "type": "function",
                "function": { "name": "prepare_task", "parameters": { "type": "object" } }
            })]),
            Some(json!("auto")),
        );
        assert_eq!(body["model"], "modele-1");
        assert_eq!(body["temperature"], 0.6);
        assert_eq!(body["max_tokens"], 256);
        assert_eq!(body["messages"][0]["role"], "user");
        assert_eq!(body["tools"][0]["function"]["name"], "prepare_task");
        assert_eq!(body["tool_choice"], "auto");

        let minimal = chat_body("modele-1", Vec::new(), None, None, None, None);
        assert!(minimal.get("temperature").is_none());
        assert!(minimal.get("max_tokens").is_none());
        assert!(minimal.get("tools").is_none());
        assert!(minimal.get("tool_choice").is_none());
    }

    /// Seul l'hôte opencode.ai reçoit `x-opencode-session`.
    #[test]
    fn only_the_opencode_host_needs_a_session_header() {
        assert!(needs_opencode_session(
            "https://opencode.ai/inference/go/openai/v1"
        ));
        assert!(needs_opencode_session("opencode.ai:443/v1"));
        assert!(!needs_opencode_session("https://api.openai.com/v1"));
        assert!(!needs_opencode_session(
            "https://pas-opencode.ai.example/v1"
        ));
        assert!(!needs_opencode_session(""));
    }

    #[test]
    fn the_opencode_session_is_stable() {
        assert_eq!(opencode_session(), opencode_session());
        assert!(opencode_session().starts_with("lavande-"));
    }

    /// Modèle du corps prioritaire, puis celui du fichier ; vide partout est une
    /// erreur explicite.
    #[test]
    fn the_model_comes_from_the_body_then_from_the_file() {
        let stored = config();
        let asked = LlmChatRequest {
            model: Some("autre-modele".to_string()),
            ..LlmChatRequest::default()
        };
        assert_eq!(
            resolve_model(&asked, &stored).expect("modèle"),
            "autre-modele"
        );
        assert_eq!(
            resolve_model(&LlmChatRequest::default(), &stored).expect("modèle du fichier"),
            "modele-1"
        );
        let empty = LlmConfig::default();
        let error = resolve_model(&LlmChatRequest::default(), &empty).expect_err("modèle requis");
        assert_eq!(error.status(), reqwest::StatusCode::BAD_REQUEST);
        assert!(
            error.message().contains("modèle LLM absent"),
            "{}",
            error.message()
        );
    }

    /// Le format de liste du front : `{ data: [{ id }] }`, doublons et entrées
    /// sans identifiant écartés.
    #[test]
    fn the_models_list_parses_the_openai_shape() {
        let entry =
            model_of(&json!({ "id": " modele-1 ", "name": "Modèle 1" })).expect("modèle nommé");
        assert_eq!(
            entry,
            LlmModel {
                id: "modele-1".to_string(),
                name: "Modèle 1".to_string()
            }
        );
        let unnamed = model_of(&json!({ "id": "modele-2" })).expect("modèle sans nom");
        assert_eq!(unnamed.name, "modele-2");
        assert!(model_of(&json!({ "id": "  " })).is_none());
        assert!(model_of(&json!({})).is_none());
    }
}
