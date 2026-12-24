use super::services::{read_json, write_json};
use axum::http::StatusCode;
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use axum::extract::{Path as RoutePath, State};
use axum::routing::{get, post, put};
use axum::{Extension, Json, Router};

use super::*;
use crate::dto::ApiJson;
use crate::state::AppState;

type Registry = Arc<BTreeMap<&'static str, Module>>;

fn registry(modules: Vec<Module>) -> Result<Registry, &'static str> {
    let mut entries = BTreeMap::new();
    for module in modules {
        let Manifest {
            id,
            name,
            api_version,
            capabilities,
        } = module.manifest;
        if id.len() > 48
            || !id.starts_with(|c: char| c.is_ascii_lowercase())
            || !id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
            || name.trim().is_empty()
            || api_version != 1
            || (capabilities.contains(&Capability::RemoteWrite)
                && !capabilities.contains(&Capability::Network))
            || capabilities
                .iter()
                .enumerate()
                .any(|(i, cap)| capabilities[..i].contains(cap))
        {
            return Err("manifeste d’extension invalide");
        }
        if entries.insert(id, module).is_some() {
            return Err("identifiant d’extension dupliqué");
        }
    }
    Ok(Arc::new(entries))
}

pub(crate) fn router() -> Router<Arc<AppState>> {
    routes(registry(modules()).expect("registre statique des extensions"))
}

fn routes(entries: Registry) -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/extensions", get(catalog))
        .route("/api/extensions/{id}", put(set_enabled))
        .route("/api/extensions/{id}/actions", post(invoke))
        .layer(axum::extract::DefaultBodyLimit::max(16 * 1024))
        .layer(Extension(entries))
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Consent {
    enabled: bool,
    api_version: u32,
    capabilities: Vec<Capability>,
}

#[derive(Serialize)]
struct Entry {
    #[serde(flatten)]
    manifest: Manifest,
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Invocation {
    api_version: u32,
    request: Value,
}

impl Manifest {
    pub(super) fn directory(self, state: &AppState) -> PathBuf {
        state.data_dir().join(format!("extension-{}", self.id))
    }

    fn accepts(self, consent: &Consent) -> bool {
        consent.api_version == self.api_version && consent.capabilities == self.capabilities
    }

    fn entry(self, state: &AppState) -> Result<Entry, ApiError> {
        let consent: Option<Consent> = read_json(&self.directory(state).join("consent.json"))?;
        Ok(Entry {
            manifest: self,
            enabled: consent.is_some_and(|c| c.enabled && self.accepts(&c)),
        })
    }
}

fn lookup<'a>(entries: &'a Registry, id: &str) -> Result<&'a Module, ApiError> {
    entries
        .get(id)
        .ok_or_else(|| ApiError::not_found("Extension inconnue."))
}

async fn catalog(
    State(state): State<Arc<AppState>>,
    Extension(entries): Extension<Registry>,
) -> Result<Json<Vec<Entry>>, ApiError> {
    entries
        .values()
        .map(|module| module.manifest.entry(&state))
        .collect::<Result<_, _>>()
        .map(Json)
}

async fn set_enabled(
    State(state): State<Arc<AppState>>,
    Extension(entries): Extension<Registry>,
    RoutePath(id): RoutePath<String>,
    ApiJson(consent): ApiJson<Consent>,
) -> Result<Json<Entry>, ApiError> {
    let module = lookup(&entries, &id)?;
    let manifest = module.manifest;
    if !manifest.accepts(&consent) {
        return Err(ApiError::conflict(
            "extension",
            "Le manifeste a changé. Rechargez les extensions.",
        ));
    }
    let _guard = module.lock.lock().await;
    let directory = manifest.directory(&state);
    fs::create_dir_all(&directory)?;
    let consent_path = directory.join("consent.json");
    let credentials = manifest.capabilities.contains(&Capability::Credentials);
    // Une réactivation ne doit jamais récupérer un jeton dont la suppression a échoué.
    if consent.enabled && credentials && !manifest.entry(&state)?.enabled {
        Context::new(manifest, &state).clear_credential().await?;
    }
    write_json(&consent_path, &consent)?;
    tracing::info!(
        extension = manifest.id,
        enabled = consent.enabled,
        "consentement d’extension"
    );
    if !consent.enabled && credentials {
        Context::new(manifest, &state).clear_credential().await?;
    }
    Ok(Json(Entry {
        manifest,
        enabled: consent.enabled,
    }))
}

async fn invoke(
    State(state): State<Arc<AppState>>,
    Extension(entries): Extension<Registry>,
    RoutePath(id): RoutePath<String>,
    ApiJson(input): ApiJson<Invocation>,
) -> Result<Json<Value>, ApiError> {
    let module = lookup(&entries, &id)?;
    let manifest = module.manifest;
    if input.api_version != manifest.api_version {
        return Err(ApiError::conflict(
            "extension",
            "Version d’extension incompatible.",
        ));
    }
    let _guard = module.lock.lock().await;
    if !manifest.entry(&state)?.enabled {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "extension",
            "Extension désactivée.",
        ));
    }
    let result = (module.handler)(Context::new(manifest, &state), input.request).await;
    tracing::info!(
        extension = manifest.id,
        success = result.is_ok(),
        "action d’extension"
    );
    result.map(Json)
}

#[cfg(test)]
mod tests;
