//! Support Google Cloud Vertex AI (LLM Gemini + Modèle de décision) :
//! - Authentification double : clé API Vertex AI (`x-goog-api-key`, Express Mode ou régionale)
//!   ou compte de service JSON Google Cloud (JWT RS256 signé via `ring`, jeton OAuth2 mis en cache).
//! - Construction d'endpoints (Express Mode global, projet + région, ou URL personnalisée).
//! - Traduction OpenAI Chat Completions <-> Gemini `generateContent` (messages, tools, usage).

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use reqwest::Client;
use ring::rand::SystemRandom;
use ring::signature::{RsaKeyPair, RSA_PKCS1_SHA256};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};

use crate::error::ApiError;
use crate::llm::LlmModel;

pub const DEFAULT_LOCATION: &str = "global";
pub const CLOUD_PLATFORM_SCOPE: &str = "https://www.googleapis.com/auth/cloud-platform";
pub const DEFAULT_TOKEN_URI: &str = "https://oauth2.googleapis.com/token";
const TOKEN_REFRESH_MARGIN: Duration = Duration::from_secs(300);
const DEFAULT_TOKEN_TTL_SECS: u64 = 3600;

/// Modèles Gemini courants sur Vertex AI (la saisie libre reste possible dans l'UI).
pub fn curated_models() -> Vec<LlmModel> {
    [
        ("gemini-2.5-flash", "Gemini 2.5 Flash"),
        ("gemini-2.5-pro", "Gemini 2.5 Pro"),
        ("gemini-2.5-flash-lite", "Gemini 2.5 Flash-Lite"),
        ("gemini-2.0-flash", "Gemini 2.0 Flash"),
    ]
    .into_iter()
    .map(|(id, name)| LlmModel {
        id: id.to_string(),
        name: name.to_string(),
    })
    .collect()
}

#[derive(Clone, Debug, Deserialize)]
pub struct ServiceAccountJson {
    pub client_email: String,
    pub private_key: String,
    #[serde(default)]
    pub token_uri: Option<String>,
    #[serde(default)]
    pub project_id: Option<String>,
}

#[derive(Clone, Debug)]
pub enum VertexCredentials {
    ApiKey(String),
    ServiceAccount(ServiceAccountJson),
}

impl VertexCredentials {
    /// Détecte automatiquement si le secret stocké est un JSON de compte de service
    /// Google Cloud (`{...}`) ou une clé API Vertex AI brute.
    pub fn parse(secret: &str) -> Result<Self, ApiError> {
        let trimmed = secret.trim();
        if trimmed.is_empty() {
            return Err(ApiError::bad_request(
                "vertex",
                "clé API ou compte de service JSON Vertex AI manquant",
            ));
        }
        if trimmed.starts_with('{') {
            let parsed: ServiceAccountJson = serde_json::from_str(trimmed).map_err(|error| {
                ApiError::bad_request(
                    "vertex",
                    format!("compte de service JSON Vertex AI invalide : {error}"),
                )
            })?;
            if parsed.client_email.trim().is_empty() || parsed.private_key.trim().is_empty() {
                return Err(ApiError::bad_request(
                    "vertex",
                    "compte de service JSON incomplet : client_email et private_key requis",
                ));
            }
            return Ok(Self::ServiceAccount(parsed));
        }
        Ok(Self::ApiKey(trimmed.to_string()))
    }
}

/// Extrait `project_id` d'un compte de service JSON stocké, si disponible.
pub fn project_id_from_secret(secret: &str) -> Option<String> {
    let trimmed = secret.trim();
    if !trimmed.starts_with('{') {
        return None;
    }
    let parsed: ServiceAccountJson = serde_json::from_str(trimmed).ok()?;
    parsed
        .project_id
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
}

fn normalize_model_id(model: &str) -> &str {
    let trimmed = model.trim();
    if let Some(rest) = trimmed.rsplit_once("/models/") {
        return rest.1;
    }
    trimmed.strip_prefix("models/").unwrap_or(trimmed)
}

fn normalize_location(location: Option<&str>) -> String {
    location
        .map(str::trim)
        .filter(|loc| !loc.is_empty())
        .unwrap_or(DEFAULT_LOCATION)
        .to_ascii_lowercase()
}

/// Construit l'URL `generateContent` Vertex AI :
/// - Endpoint personnalisé si renseigné (ex. proxy ou test) ;
/// - Projet + région si `project` est fourni (`global` ou `<region>-aiplatform.googleapis.com`) ;
/// - Express Mode (`https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent`) sinon.
pub fn llm_generate_url(
    custom_endpoint: &str,
    project: Option<&str>,
    location: Option<&str>,
    model: &str,
) -> String {
    let model_id = normalize_model_id(model);
    let custom = custom_endpoint.trim().trim_end_matches('/');
    if !custom.is_empty() {
        if custom.contains(":generateContent") {
            return custom.to_string();
        }
        if custom.ends_with("/models") {
            return format!("{custom}/{model_id}:generateContent");
        }
        return format!("{custom}/publishers/google/models/{model_id}:generateContent");
    }
    let project = project.map(str::trim).filter(|p| !p.is_empty());
    match project {
        Some(project_id) => {
            let loc = normalize_location(location);
            let host = if loc.eq_ignore_ascii_case("global") {
                "https://aiplatform.googleapis.com".to_string()
            } else {
                format!("https://{loc}-aiplatform.googleapis.com")
            };
            format!(
                "{host}/v1/projects/{project_id}/locations/{loc}/publishers/google/models/{model_id}:generateContent"
            )
        }
        None => format!(
            "https://aiplatform.googleapis.com/v1/publishers/google/models/{model_id}:generateContent"
        ),
    }
}

/// Construit l'URL Vertex AI Decisions (`v1beta1`) :
/// - Endpoint personnalisé si renseigné ;
/// - Projet + région si `project` est fourni ;
/// - Express Mode (`https://aiplatform.googleapis.com/v1beta1/decisions`) sinon.
pub fn decision_url(
    custom_endpoint: &str,
    project: Option<&str>,
    location: Option<&str>,
) -> String {
    let custom = custom_endpoint.trim().trim_end_matches('/');
    if !custom.is_empty() {
        return custom.to_string();
    }
    let project = project.map(str::trim).filter(|p| !p.is_empty());
    match project {
        Some(project_id) => {
            let loc = normalize_location(location);
            let host = if loc.eq_ignore_ascii_case("global") {
                "https://aiplatform.googleapis.com".to_string()
            } else {
                format!("https://{loc}-aiplatform.googleapis.com")
            };
            format!("{host}/v1beta1/projects/{project_id}/locations/{loc}/decisions")
        }
        None => "https://aiplatform.googleapis.com/v1beta1/decisions".to_string(),
    }
}

#[derive(Clone, Debug)]
struct CachedToken {
    access_token: String,
    expires_at: Instant,
}

fn token_cache() -> &'static Mutex<HashMap<String, CachedToken>> {
    static CACHE: OnceLock<Mutex<HashMap<String, CachedToken>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cache_key(sa: &ServiceAccountJson, token_uri: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(sa.client_email.trim().as_bytes());
    hasher.update(b"\0");
    hasher.update(token_uri.as_bytes());
    hasher.update(b"\0");
    hasher.update(sa.private_key.trim().as_bytes());
    URL_SAFE_NO_PAD.encode(hasher.finalize())
}

/// Décode un bloc PEM PKCS#8 (`-----BEGIN PRIVATE KEY-----`) en octets DER.
pub fn decode_pkcs8_pem(pem: &str) -> Result<Vec<u8>, ApiError> {
    let body: String = pem
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with("-----"))
        .collect();
    if body.is_empty() {
        return Err(ApiError::bad_request(
            "vertex",
            "clé privée PEM vide dans le compte de service JSON",
        ));
    }
    STANDARD.decode(body.as_bytes()).map_err(|error| {
        ApiError::bad_request(
            "vertex",
            format!("clé privée PEM illisible (base64 invalide) : {error}"),
        )
    })
}

/// Signe un JWT RS256 Google OAuth2 pour un compte de service (validité 1 h).
pub fn sign_service_account_jwt(
    sa: &ServiceAccountJson,
    token_uri: &str,
    now_secs: u64,
) -> Result<String, ApiError> {
    let der = decode_pkcs8_pem(&sa.private_key)?;
    let key_pair = RsaKeyPair::from_pkcs8(&der).map_err(|_| {
        ApiError::bad_request(
            "vertex",
            "clé privée RSA PKCS#8 invalide dans le compte de service JSON",
        )
    })?;

    let header = json!({ "alg": "RS256", "typ": "JWT" });
    let claims = json!({
        "iss": sa.client_email.trim(),
        "scope": CLOUD_PLATFORM_SCOPE,
        "aud": token_uri,
        "iat": now_secs,
        "exp": now_secs + DEFAULT_TOKEN_TTL_SECS,
    });

    let encoded_header = URL_SAFE_NO_PAD.encode(
        serde_json::to_vec(&header)
            .map_err(|e| ApiError::internal("vertex", format!("JWT header : {e}")))?,
    );
    let encoded_claims = URL_SAFE_NO_PAD.encode(
        serde_json::to_vec(&claims)
            .map_err(|e| ApiError::internal("vertex", format!("JWT claims : {e}")))?,
    );
    let signing_input = format!("{encoded_header}.{encoded_claims}");

    let rng = SystemRandom::new();
    let mut signature = vec![0u8; key_pair.public().modulus_len()];
    key_pair
        .sign(
            &RSA_PKCS1_SHA256,
            &rng,
            signing_input.as_bytes(),
            &mut signature,
        )
        .map_err(|_| ApiError::internal("vertex", "signature JWT RS256 échouée"))?;

    let encoded_sig = URL_SAFE_NO_PAD.encode(&signature);
    Ok(format!("{signing_input}.{encoded_sig}"))
}

#[derive(Deserialize)]
struct OAuthTokenResponse {
    access_token: String,
    #[serde(default)]
    expires_in: Option<u64>,
}

/// Renvoie la paire `(header_name, header_value)` prête pour un appel Vertex AI :
/// - Clé API → `("x-goog-api-key", key)`
/// - Compte de service JSON → `("authorization", "Bearer <access_token>")` (avec cache mémoire)
pub async fn auth_header(
    client: &Client,
    secret: &str,
) -> Result<(&'static str, String), ApiError> {
    match VertexCredentials::parse(secret)? {
        VertexCredentials::ApiKey(key) => Ok(("x-goog-api-key", key)),
        VertexCredentials::ServiceAccount(sa) => {
            let token_uri = sa
                .token_uri
                .as_deref()
                .map(str::trim)
                .filter(|u| !u.is_empty())
                .unwrap_or(DEFAULT_TOKEN_URI);
            let key = cache_key(&sa, token_uri);

            if let Ok(guard) = token_cache().lock() {
                if let Some(cached) = guard.get(&key) {
                    if cached.expires_at > Instant::now() + TOKEN_REFRESH_MARGIN {
                        return Ok(("authorization", format!("Bearer {}", cached.access_token)));
                    }
                }
            }

            let now_secs = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(|e| ApiError::internal("vertex", format!("horloge système : {e}")))?
                .as_secs();
            let assertion = sign_service_account_jwt(&sa, token_uri, now_secs)?;
            let form_body = format!(
                "grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion={assertion}"
            );

            let response = client
                .post(token_uri)
                .header("content-type", "application/x-www-form-urlencoded")
                .header("accept", "application/json")
                .body(form_body)
                .send()
                .await
                .map_err(|error| {
                    ApiError::transport(
                        "vertex",
                        format!("échange de jeton OAuth2 Google impossible : {error}"),
                    )
                })?;

            let status = response.status();
            let text = response.text().await.unwrap_or_default();
            if !status.is_success() {
                let detail = text.split_whitespace().collect::<Vec<_>>().join(" ");
                let snippet: String = detail.chars().take(200).collect();
                return Err(ApiError::gateway(
                    "vertex",
                    format!(
                        "OAuth2 Google a refusé le compte de service ({}){}",
                        status.as_u16(),
                        if snippet.is_empty() {
                            String::new()
                        } else {
                            format!(" · {snippet}")
                        }
                    ),
                ));
            }

            let parsed: OAuthTokenResponse = serde_json::from_str(&text).map_err(|error| {
                ApiError::gateway(
                    "vertex",
                    format!("réponse OAuth2 Google illisible : {error}"),
                )
            })?;
            let ttl = parsed.expires_in.unwrap_or(DEFAULT_TOKEN_TTL_SECS);
            if let Ok(mut guard) = token_cache().lock() {
                guard.insert(
                    key,
                    CachedToken {
                        access_token: parsed.access_token.clone(),
                        expires_at: Instant::now() + Duration::from_secs(ttl),
                    },
                );
            }
            Ok(("authorization", format!("Bearer {}", parsed.access_token)))
        }
    }
}

fn message_text(content: Option<&Value>) -> String {
    match content {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|item| {
                if item.get("type").and_then(Value::as_str) == Some("text") {
                    item.get("text").and_then(Value::as_str)
                } else {
                    None
                }
            })
            .collect::<Vec<_>>()
            .join("\n"),
        _ => String::new(),
    }
}

/// Retire les clés JSON Schema non acceptées par Gemini (`$schema`, `additionalProperties`).
fn sanitize_gemini_schema(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut out = Map::new();
            for (k, v) in map {
                if k == "$schema" || k == "additionalProperties" {
                    continue;
                }
                out.insert(k.clone(), sanitize_gemini_schema(v));
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.iter().map(sanitize_gemini_schema).collect()),
        other => other.clone(),
    }
}

/// Convertit une requête OpenAI Chat Completions en requête Gemini `generateContent`.
pub fn openai_to_gemini_request(
    messages: &[Value],
    temperature: Option<f64>,
    max_tokens: Option<u32>,
    tools: Option<&[Value]>,
    tool_choice: Option<&Value>,
) -> Value {
    let mut system_parts: Vec<Value> = Vec::new();
    let mut contents: Vec<Value> = Vec::new();

    for msg in messages {
        let role = msg.get("role").and_then(Value::as_str).unwrap_or("user");
        let text = message_text(msg.get("content"));
        if text.trim().is_empty() {
            continue;
        }
        if role == "system" || role == "developer" {
            system_parts.push(json!({ "text": text }));
        } else {
            let gemini_role = if role == "assistant" { "model" } else { "user" };
            contents.push(json!({
                "role": gemini_role,
                "parts": [{ "text": text }],
            }));
        }
    }

    if contents.is_empty() {
        contents.push(json!({ "role": "user", "parts": [{ "text": "" }] }));
    }

    let mut body = json!({ "contents": contents });
    if !system_parts.is_empty() {
        body["systemInstruction"] = json!({ "parts": system_parts });
    }

    let mut gen_cfg = Map::new();
    if let Some(temp) = temperature {
        gen_cfg.insert("temperature".to_string(), json!(temp));
    }
    if let Some(max_tok) = max_tokens {
        gen_cfg.insert("maxOutputTokens".to_string(), json!(max_tok));
    }
    if !gen_cfg.is_empty() {
        body["generationConfig"] = Value::Object(gen_cfg);
    }

    if let Some(tool_list) = tools.filter(|list| !list.is_empty()) {
        let mut declarations = Vec::new();
        for tool in tool_list {
            let Some(func) = tool.get("function") else {
                continue;
            };
            let Some(name) = func.get("name").and_then(Value::as_str) else {
                continue;
            };
            let mut decl = Map::new();
            decl.insert("name".to_string(), json!(name));
            if let Some(desc) = func.get("description").and_then(Value::as_str) {
                decl.insert("description".to_string(), json!(desc));
            }
            if let Some(params) = func.get("parameters") {
                decl.insert("parameters".to_string(), sanitize_gemini_schema(params));
            }
            declarations.push(Value::Object(decl));
        }
        if !declarations.is_empty() {
            body["tools"] = json!([{ "functionDeclarations": declarations }]);
            if let Some(choice) = tool_choice {
                let fc = match choice.as_str() {
                    Some("none") => Some(json!({ "mode": "NONE" })),
                    Some("required") => Some(json!({ "mode": "ANY" })),
                    Some("auto") => Some(json!({ "mode": "AUTO" })),
                    _ => choice
                        .get("function")
                        .and_then(|f| f.get("name"))
                        .and_then(Value::as_str)
                        .map(|name| {
                            json!({
                                "mode": "ANY",
                                "allowedFunctionNames": [name],
                            })
                        }),
                };
                if let Some(config) = fc {
                    body["toolConfig"] = json!({ "functionCallingConfig": config });
                }
            }
        }
    }

    body
}

/// Convertit une réponse Gemini `generateContent` en réponse OpenAI Chat Completions
/// compatible avec tout le reste de Lavande (`choices[0].message.{content, tool_calls}`, `usage`).
pub fn gemini_to_openai_response(gemini: &Value, model: &str) -> Result<Value, ApiError> {
    let candidate = gemini
        .get("candidates")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .ok_or_else(|| {
            ApiError::gateway(
                "vertex",
                "réponse Vertex AI incomplète : aucun candidat retourné",
            )
        })?;

    let parts = candidate
        .get("content")
        .and_then(|c| c.get("parts"))
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut text_chunks = Vec::new();
    let mut tool_calls = Vec::new();
    for part in &parts {
        if part.get("thought").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        if let Some(text) = part.get("text").and_then(Value::as_str) {
            if !text.is_empty() {
                text_chunks.push(text);
            }
        }
        if let Some(call) = part.get("functionCall") {
            if let Some(name) = call.get("name").and_then(Value::as_str) {
                let args = call.get("args").cloned().unwrap_or_else(|| json!({}));
                let args_str = serde_json::to_string(&args).unwrap_or_else(|_| "{}".to_string());
                tool_calls.push(json!({
                    "id": format!("call_{}", tool_calls.len()),
                    "type": "function",
                    "function": {
                        "name": name,
                        "arguments": args_str,
                    },
                }));
            }
        }
    }

    let joined = text_chunks.join("");
    let mut message = Map::new();
    message.insert("role".to_string(), json!("assistant"));
    if joined.is_empty() && !tool_calls.is_empty() {
        message.insert("content".to_string(), Value::Null);
    } else {
        message.insert("content".to_string(), json!(joined));
    }
    if !tool_calls.is_empty() {
        message.insert("tool_calls".to_string(), Value::Array(tool_calls));
    }

    let prompt_tokens = gemini
        .get("usageMetadata")
        .and_then(|u| u.get("promptTokenCount"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let completion_tokens = gemini
        .get("usageMetadata")
        .and_then(|u| u.get("candidatesTokenCount"))
        .and_then(Value::as_u64)
        .unwrap_or(0);

    let finish_reason = if message.contains_key("tool_calls") {
        "tool_calls"
    } else {
        "stop"
    };

    Ok(json!({
        "model": model,
        "choices": [{
            "index": 0,
            "message": Value::Object(message),
            "finish_reason": finish_reason,
        }],
        "usage": {
            "prompt_tokens": prompt_tokens,
            "completion_tokens": completion_tokens,
            "total_tokens": prompt_tokens + completion_tokens,
        },
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn llm_url_handles_express_global_regional_and_custom() {
        assert_eq!(
            llm_generate_url("", None, None, "gemini-2.5-flash"),
            "https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-flash:generateContent"
        );
        assert_eq!(
            llm_generate_url("", Some("my-proj"), None, "gemini-2.5-pro"),
            "https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/publishers/google/models/gemini-2.5-pro:generateContent"
        );
        assert_eq!(
            llm_generate_url("", Some("my-proj"), Some("europe-west1"), "models/gemini-2.5-flash"),
            "https://europe-west1-aiplatform.googleapis.com/v1/projects/my-proj/locations/europe-west1/publishers/google/models/gemini-2.5-flash:generateContent"
        );
        assert_eq!(
            llm_generate_url("http://127.0.0.1:9999/v1", None, None, "gemini-2.5-flash"),
            "http://127.0.0.1:9999/v1/publishers/google/models/gemini-2.5-flash:generateContent"
        );
        assert_eq!(
            llm_generate_url(
                "http://127.0.0.1:9999/custom:generateContent",
                None,
                None,
                "gemini-2.5-flash"
            ),
            "http://127.0.0.1:9999/custom:generateContent"
        );
    }

    #[test]
    fn decision_url_handles_express_global_regional_and_custom() {
        assert_eq!(
            decision_url("", None, None),
            "https://aiplatform.googleapis.com/v1beta1/decisions"
        );
        assert_eq!(
            decision_url("", Some("my-proj"), Some("global")),
            "https://aiplatform.googleapis.com/v1beta1/projects/my-proj/locations/global/decisions"
        );
        assert_eq!(
            decision_url("", Some("my-proj"), Some("us-central1")),
            "https://us-central1-aiplatform.googleapis.com/v1beta1/projects/my-proj/locations/us-central1/decisions"
        );
        assert_eq!(
            decision_url("http://127.0.0.1:8888/decisions", Some("my-proj"), None),
            "http://127.0.0.1:8888/decisions"
        );
    }

    #[test]
    fn credentials_auto_detect_api_key_vs_service_account() {
        match VertexCredentials::parse("AQ.Ab8RN6-example").expect("api key") {
            VertexCredentials::ApiKey(k) => assert_eq!(k, "AQ.Ab8RN6-example"),
            VertexCredentials::ServiceAccount(_) => panic!("expected api key"),
        }
        let sa_json = r#"{"type":"service_account","project_id":"demo-123","client_email":"bot@demo-123.iam.gserviceaccount.com","private_key":"-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n"}"#;
        match VertexCredentials::parse(sa_json).expect("sa") {
            VertexCredentials::ServiceAccount(sa) => {
                assert_eq!(sa.client_email, "bot@demo-123.iam.gserviceaccount.com");
                assert_eq!(sa.project_id.as_deref(), Some("demo-123"));
            }
            VertexCredentials::ApiKey(_) => panic!("expected service account"),
        }
        assert_eq!(project_id_from_secret(sa_json).as_deref(), Some("demo-123"));
        assert_eq!(project_id_from_secret("AIza-raw"), None);
    }

    #[test]
    fn openai_to_gemini_converts_system_messages_tools_and_choice() {
        let messages = vec![
            json!({ "role": "system", "content": "Tu es un assistant." }),
            json!({ "role": "user", "content": "Crée une tâche." }),
        ];
        let tools = vec![json!({
            "type": "function",
            "function": {
                "name": "prepare_task",
                "description": "Prépare une tâche",
                "parameters": {
                    "$schema": "http://json-schema.org/draft-07/schema#",
                    "type": "object",
                    "additionalProperties": false,
                    "properties": { "title": { "type": "string" } },
                    "required": ["title"]
                }
            }
        })];
        let req = openai_to_gemini_request(
            &messages,
            Some(0.2),
            Some(512),
            Some(&tools),
            Some(&json!("required")),
        );
        assert_eq!(
            req["systemInstruction"]["parts"][0]["text"],
            "Tu es un assistant."
        );
        assert_eq!(req["contents"][0]["role"], "user");
        assert_eq!(req["contents"][0]["parts"][0]["text"], "Crée une tâche.");
        assert_eq!(req["generationConfig"]["temperature"], 0.2);
        assert_eq!(req["generationConfig"]["maxOutputTokens"], 512);
        assert_eq!(
            req["tools"][0]["functionDeclarations"][0]["name"],
            "prepare_task"
        );
        assert!(req["tools"][0]["functionDeclarations"][0]["parameters"]
            .get("additionalProperties")
            .is_none());
        assert_eq!(req["toolConfig"]["functionCallingConfig"]["mode"], "ANY");
    }

    #[test]
    fn gemini_to_openai_converts_text_tool_calls_and_usage() {
        let gemini = json!({
            "candidates": [{
                "content": {
                    "role": "model",
                    "parts": [
                        { "text": "Voici : " },
                        { "functionCall": { "name": "prepare_task", "args": { "title": "Relancer Paul" } } }
                    ]
                }
            }],
            "usageMetadata": {
                "promptTokenCount": 42,
                "candidatesTokenCount": 18
            }
        });
        let converted = gemini_to_openai_response(&gemini, "gemini-2.5-flash").expect("convert");
        assert_eq!(converted["model"], "gemini-2.5-flash");
        assert_eq!(converted["choices"][0]["message"]["content"], "Voici : ");
        assert_eq!(
            converted["choices"][0]["message"]["tool_calls"][0]["function"]["name"],
            "prepare_task"
        );
        assert_eq!(converted["choices"][0]["finish_reason"], "tool_calls");
        assert_eq!(converted["usage"]["prompt_tokens"], 42);
        assert_eq!(converted["usage"]["completion_tokens"], 18);
        assert_eq!(converted["usage"]["total_tokens"], 60);
    }
}
