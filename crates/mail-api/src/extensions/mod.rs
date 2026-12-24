//! SDK v1 : modules de confiance liés à la compilation.

#[cfg(debug_assertions)]
mod greeting;
mod host;
mod services;
mod umbra;

use std::future::Future;

use futures::future::BoxFuture;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

use crate::error::ApiError;
pub(crate) use host::router;
pub use services::{Connection, Context};

fn modules() -> Vec<Module> {
    vec![
        #[cfg(debug_assertions)]
        greeting::module(),
        umbra::module(),
    ]
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Capability {
    Settings,
    Credentials,
    Network,
    RemoteWrite,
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
