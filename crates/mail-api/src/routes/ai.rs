//! `/api/ai`: agent IA branché sur GitHub Copilot et fournisseur LLM côté
//! serveur. Les jetons et les clés restent dans le démon ; le front ne voit que
//! l'état de la connexion.

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde_json::Value;

use crate::copilot::{
    self, ConnectionResponse, CopilotModel, LogoutResponse, StartRequest, StartResponse,
    StatusQuery, StatusResponse,
};
use crate::dto::ApiJson;
use crate::error::ApiError;
use crate::events::Event;
use crate::llm::{self, LlmChatRequest, LlmModel, ProbeResponse, PublicLlmConfig, UpdateLlmConfig};
use crate::state::AppState;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/ai/copilot/start", post(start))
        .route("/api/ai/copilot/status", get(status))
        .route("/api/ai/copilot/session", get(session))
        .route("/api/ai/copilot/models", get(models))
        .route("/api/ai/copilot/logout", post(logout))
        .route("/api/ai/llm/config", get(llm_config).put(put_llm_config))
        .route("/api/ai/llm/probe", post(llm_probe))
        .route("/api/ai/llm/models", get(llm_models))
        .route("/api/ai/chat", post(chat))
}

async fn start(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<StartRequest>,
) -> Result<(StatusCode, Json<StartResponse>), ApiError> {
    let response = copilot::start(&state, request).await?;
    Ok((StatusCode::CREATED, Json(response)))
}

async fn status(
    State(state): State<Arc<AppState>>,
    Query(query): Query<StatusQuery>,
) -> Result<Json<StatusResponse>, ApiError> {
    copilot::status(&state, &query.session).await.map(Json)
}

async fn session(State(state): State<Arc<AppState>>) -> Result<Json<ConnectionResponse>, ApiError> {
    copilot::connection(&state).await.map(Json)
}

async fn models(State(state): State<Arc<AppState>>) -> Result<Json<Vec<CopilotModel>>, ApiError> {
    copilot::models(&state).await.map(Json)
}

async fn logout(State(state): State<Arc<AppState>>) -> Result<Json<LogoutResponse>, ApiError> {
    copilot::logout(&state).await.map(Json)
}

async fn chat(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<LlmChatRequest>,
) -> Result<Json<Value>, ApiError> {
    llm::chat(&state, request).await.map(Json)
}

async fn llm_config(State(state): State<Arc<AppState>>) -> Result<Json<PublicLlmConfig>, ApiError> {
    let config = llm::load_config(&state).await?;
    llm::public_config(&state, config).await.map(Json)
}

async fn put_llm_config(
    State(state): State<Arc<AppState>>,
    ApiJson(payload): ApiJson<UpdateLlmConfig>,
) -> Result<Json<PublicLlmConfig>, ApiError> {
    let config = payload.config.normalized();
    let previous_key = crate::llm::api_key(&state).await?;
    let next_key = if payload.clear_api_key {
        Some(None)
    } else {
        payload
            .api_key
            .as_deref()
            .map(str::trim)
            .filter(|key| !key.is_empty())
            .map(|key| Some(key.to_string()))
    };
    match next_key.as_ref() {
        Some(Some(key)) => crate::llm::set_api_key(&state, key).await?,
        Some(None) => crate::llm::remove_api_key(&state).await?,
        None => {}
    }
    if let Err(error) = crate::llm::save_config(state.llm_path(), &config) {
        if next_key.is_some() {
            match previous_key {
                Some(key) => {
                    let _ = crate::llm::set_api_key(&state, &key).await;
                }
                None => {
                    let _ = crate::llm::remove_api_key(&state).await;
                }
            }
        }
        return Err(error);
    }
    state.events().publish(Event {
        kind: "llm-config-updated",
        account_id: String::new(),
        folder_path: String::new(),
        report: None,
        new_mails: Vec::new(),
    });
    llm::public_config(&state, config).await.map(Json)
}

async fn llm_probe(State(state): State<Arc<AppState>>) -> Result<Json<ProbeResponse>, ApiError> {
    llm::probe(&state).await.map(Json)
}

async fn llm_models(State(state): State<Arc<AppState>>) -> Result<Json<Vec<LlmModel>>, ApiError> {
    llm::models(&state).await.map(Json)
}
