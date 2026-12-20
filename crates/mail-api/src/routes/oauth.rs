//! `/api/oauth`: consentement dans le navigateur, retour loopback, état de la
//! session. Aucun jeton ne sort du service.

use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};

use crate::dto::ApiJson;
use crate::error::ApiError;
use crate::oauth_flow::{
    self, CallbackQuery, DeviceStartResponse, StartRequest, StartResponse, StatusQuery,
    StatusResponse,
};
use crate::state::AppState;

#[derive(Deserialize)]
pub struct SessionRequest {
    pub session: String,
}

#[derive(Deserialize)]
pub struct ReconnectRequest {
    pub account_id: String,
    /// Surcharge réservée aux tests du flux appareil.
    #[serde(default)]
    pub device_endpoint: Option<String>,
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/oauth/start", post(start))
        .route("/api/oauth/reconnect", post(reconnect))
        .route("/api/oauth/callback", get(callback))
        .route("/api/oauth/complete", post(complete))
        .route("/api/oauth/status", get(status))
        .route("/api/oauth/device/start", post(device_start))
        .route("/api/oauth/device/reconnect", post(device_reconnect))
        .route("/api/oauth/device/poll", post(device_poll))
        .route("/api/oauth/providers", get(list_providers))
        .route(
            "/api/oauth/providers/{provider}",
            put(save_provider).delete(delete_provider),
        )
}

async fn start(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<StartRequest>,
) -> Result<(axum::http::StatusCode, Json<StartResponse>), ApiError> {
    let response = oauth_flow::start(&state, request).await?;
    Ok((axum::http::StatusCode::CREATED, Json(response)))
}

/// Réautorisation d'un compte existant : la session rendue se termine par les
/// routes `complete`/`status` habituelles.
async fn reconnect(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<ReconnectRequest>,
) -> Result<(axum::http::StatusCode, Json<StartResponse>), ApiError> {
    let response = oauth_flow::start_reconnect(&state, &request.account_id).await?;
    Ok((axum::http::StatusCode::CREATED, Json(response)))
}

async fn callback(
    State(state): State<Arc<AppState>>,
    Query(query): Query<CallbackQuery>,
) -> (axum::http::StatusCode, axum::response::Html<String>) {
    let (status, body) = oauth_flow::callback(&state, query).await;
    if status.is_success() {
        crate::events::watch_all(&state).await;
    }
    (status, axum::response::Html(body))
}

async fn status(
    State(state): State<Arc<AppState>>,
    Query(query): Query<StatusQuery>,
) -> Result<Json<StatusResponse>, ApiError> {
    oauth_flow::status(&state, &query.session).map(Json)
}

async fn complete(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<SessionRequest>,
) -> Result<Json<StatusResponse>, ApiError> {
    let response = oauth_flow::complete(&state, &request.session).await?;
    if response.account_id.is_some() {
        crate::events::watch_all(&state).await;
    }
    Ok(Json(response))
}

/// Flux appareil : le code à saisir dans le navigateur, puis des interrogations
/// qui n'appellent le fournisseur qu'à la cadence négociée.
async fn device_start(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<StartRequest>,
) -> Result<(axum::http::StatusCode, Json<DeviceStartResponse>), ApiError> {
    let response = oauth_flow::device_start(&state, request).await?;
    Ok((axum::http::StatusCode::CREATED, Json(response)))
}

async fn device_reconnect(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<ReconnectRequest>,
) -> Result<(axum::http::StatusCode, Json<DeviceStartResponse>), ApiError> {
    let response = oauth_flow::device_reconnect(
        &state,
        &request.account_id,
        request.device_endpoint.as_deref(),
    )
    .await?;
    Ok((axum::http::StatusCode::CREATED, Json(response)))
}

async fn device_poll(
    State(state): State<Arc<AppState>>,
    ApiJson(request): ApiJson<SessionRequest>,
) -> Result<Json<StatusResponse>, ApiError> {
    let response = oauth_flow::device_poll(&state, &request.session).await?;
    if response.account_id.is_some() {
        crate::events::watch_all(&state).await;
    }
    Ok(Json(response))
}

#[derive(Serialize)]
pub struct OAuthProviderStatus {
    pub provider: &'static str,
    pub configured: bool,
    /// `"env"` (variable serveur), `"saved"` (coffre chiffré) ou `"none"`.
    pub source: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_id: Option<String>,
    pub has_secret: bool,
}

#[derive(Serialize)]
pub struct OAuthProvidersResponse {
    pub redirect_uri: String,
    pub providers: Vec<OAuthProviderStatus>,
}

#[derive(Deserialize)]
pub struct SaveOAuthProviderRequest {
    pub client_id: String,
    #[serde(default)]
    pub client_secret: Option<String>,
}

fn canonical_provider(raw: &str) -> Result<&'static str, ApiError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "google" => Ok("google"),
        "microsoft" => Ok("microsoft"),
        other => Err(ApiError::bad_request(
            "config",
            format!("fournisseur OAuth2 inconnu : « {other} »"),
        )),
    }
}

async fn provider_status(
    state: &AppState,
    provider: &'static str,
) -> Result<OAuthProviderStatus, ApiError> {
    let (env_id, env_secret) = oauth_flow::env_provider_credentials(provider);
    if let Some(id) = env_id {
        return Ok(OAuthProviderStatus {
            provider,
            configured: true,
            source: "env",
            client_id: Some(id),
            has_secret: env_secret.is_some(),
        });
    }
    if let Some((saved_id, saved_secret)) = state.oauth_provider_credentials(provider).await? {
        return Ok(OAuthProviderStatus {
            provider,
            configured: true,
            source: "saved",
            client_id: Some(saved_id),
            has_secret: !saved_secret.is_empty(),
        });
    }
    Ok(OAuthProviderStatus {
        provider,
        configured: false,
        source: "none",
        client_id: None,
        has_secret: false,
    })
}

async fn list_providers(
    State(state): State<Arc<AppState>>,
) -> Result<Json<OAuthProvidersResponse>, ApiError> {
    let mut providers = Vec::with_capacity(2);
    for provider in ["google", "microsoft"] {
        providers.push(provider_status(&state, provider).await?);
    }
    Ok(Json(OAuthProvidersResponse {
        redirect_uri: format!("{}/api/oauth/callback", state.public_url()),
        providers,
    }))
}

async fn save_provider(
    State(state): State<Arc<AppState>>,
    Path(raw_provider): Path<String>,
    ApiJson(request): ApiJson<SaveOAuthProviderRequest>,
) -> Result<Json<OAuthProviderStatus>, ApiError> {
    let provider = canonical_provider(&raw_provider)?;
    let client_id = request.client_id.trim();
    if client_id.is_empty() {
        return Err(ApiError::bad_request(
            "config",
            "l'identifiant d'application (client_id) est obligatoire",
        ));
    }
    let existing_secret = state
        .oauth_provider_credentials(provider)
        .await?
        .map(|(_, secret)| secret)
        .unwrap_or_default();
    let client_secret = match request.client_secret.as_deref().map(str::trim) {
        Some(secret) if !secret.is_empty() => secret.to_string(),
        _ => existing_secret,
    };
    if provider == "google"
        && !oauth_flow::is_loopback_url(state.public_url())
        && client_secret.is_empty()
    {
        return Err(ApiError::bad_request(
            "config",
            "un client Google « Application Web » exige aussi le secret du client (client_secret)",
        ));
    }
    state
        .set_oauth_provider_credentials(provider, client_id, &client_secret)
        .await?;
    tracing::info!(provider, "identifiants OAuth2 du fournisseur enregistrés");
    Ok(Json(provider_status(&state, provider).await?))
}

async fn delete_provider(
    State(state): State<Arc<AppState>>,
    Path(raw_provider): Path<String>,
) -> Result<Json<OAuthProviderStatus>, ApiError> {
    let provider = canonical_provider(&raw_provider)?;
    state.remove_oauth_provider_credentials(provider).await?;
    tracing::info!(provider, "identifiants OAuth2 du fournisseur supprimés");
    Ok(Json(provider_status(&state, provider).await?))
}
