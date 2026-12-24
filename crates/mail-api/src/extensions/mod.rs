//! Modules natifs de confiance (v1) et paquets signés installables (v2).

mod aliases;

#[cfg(debug_assertions)]
mod greeting;
mod host;
mod package;
pub mod rspamd;
mod sandbox;
mod services;
mod store;

use std::future::Future;

use futures::future::BoxFuture;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::error::ApiError;
pub use services::{Connection, Context};
pub(crate) use store::SpamPolicy;

pub(crate) fn router() -> axum::Router<std::sync::Arc<crate::state::AppState>> {
    host::router().merge(store::router())
}

fn modules() -> Vec<Module> {
    vec![
        #[cfg(debug_assertions)]
        greeting::module(),
    ]
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Capability {
    Settings,
    Credentials,
    Network,
    RemoteWrite,
    MailScan,
    SpamMove,
    SpamLearn,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub id: &'static str,
    pub name: &'static str,
    pub api_version: u32,
    pub capabilities: &'static [Capability],
}

type Handler = dyn Fn(Context, Value) -> BoxFuture<'static, Result<Value, ApiError>> + Send + Sync;

pub struct Module {
    manifest: Manifest,
    handler: Box<Handler>,
    lock: Mutex<()>,
}

impl Module {
    pub fn new<T, F, Fut>(manifest: Manifest, handle: F) -> Self
    where
        T: DeserializeOwned,
        F: Fn(Context, T) -> Fut + Send + Sync + 'static,
        Fut: Future<Output = Result<Value, ApiError>> + Send + 'static,
    {
        Self {
            manifest,
            handler: Box::new(move |context, input| match serde_json::from_value(input) {
                Ok(request) => Box::pin(handle(context, request)),
                Err(_) => {
                    Box::pin(async { Err(ApiError::bad_request("extension", "Action invalide.")) })
                }
            }),
            lock: Mutex::new(()),
        }
    }
}
