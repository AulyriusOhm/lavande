//! Boutique v2. Les données signées ne sont jamais extraites sur le disque ni
//! chargées comme code natif. Seuls les adaptateurs de l’hôte effectuent des E/S.

mod antispam;
mod catalog;

pub(crate) use antispam::SpamPolicy;

use std::collections::{BTreeMap, VecDeque};
use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, Path, State};
use axum::http::{header, StatusCode};
use axum::routing::{get, post};
use axum::{Extension, Json, Router};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;

use super::package::{self, Metadata, Package, Panel};
use super::{aliases, sandbox, services, Capability, Context};
use crate::dto::ApiJson;
use crate::error::ApiError;
use crate::state::AppState;
use catalog::{Catalog, OFFICIAL};

const STORE_FILE: &str = "extension-store-v2.json";
const MAX_INSTALLED: usize = 32;
const MAX_SOURCES: usize = 8;
const MAX_AUDIT: usize = 100;

type Gate = Arc<Mutex<()>>;
type Reply = ([(header::HeaderName, &'static str); 1], Json<Value>);

fn reply(body: Value) -> Reply {
    ([(header::CACHE_CONTROL, "private, no-store")], Json(body))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/extensions/store", get(snapshot).post(change))
        .layer(DefaultBodyLimit::max(2 * 1024 * 1024))
        .route("/api/extensions/store/umbra/session", get(umbra_session))
        .route(
            "/api/extensions/store/{id}/actions",
            post(invoke).layer(DefaultBodyLimit::max(32 * 1024)),
        )
        .layer(Extension(Gate::default()))
}

fn bad(message: &str) -> ApiError {
    ApiError::bad_request("extension", message)
}
fn conflict(message: &str) -> ApiError {
    ApiError::conflict("extension", message)
}
fn changed() -> ApiError {
    conflict("L’extension a changé. Actualisez la boutique.")
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Installed {
    source_id: Option<String>,
    manifest: Metadata,
    sha256: String,
    public_key: String,
    enabled: bool,
}

#[derive(Serialize, Deserialize)]
struct Installation {
    entry: Installed,
    envelope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    spam: Option<antispam::Settings>,
}

impl Installation {
    async fn inspect(
        envelope: String,
        expected: Option<&str>,
        source_id: Option<String>,
    ) -> Result<Self, ApiError> {
        let (public_key, pkg) = package::verify_package(envelope.as_bytes(), expected)?;
        catalog::check_identity(&pkg.manifest.id, &public_key)?;
        if let Some(bytes) = pkg.wasm {
            tokio::task::spawn_blocking(move || sandbox::validate(&bytes))
                .await
                .map_err(|_| bad("Validation WebAssembly interrompue."))??;
        }
        Ok(Self {
            entry: Installed {
                source_id,
                manifest: pkg.manifest,
                sha256: package::sha256(envelope.as_bytes()),
                public_key,
                enabled: false,
            },
            envelope,
            spam: None,
        })
    }

    fn verified(&self) -> Result<Package, ApiError> {
        let bytes = self.envelope.as_bytes();
        if package::sha256(bytes) != self.entry.sha256 {
            return Err(changed());
        }
        let (key, pkg) = package::verify_package(bytes, Some(&self.entry.public_key))?;
        catalog::check_identity(&pkg.manifest.id, &key)?;
        if pkg.manifest != self.entry.manifest {
            return Err(changed());
        }
        Ok(pkg)
    }

    async fn revoke(&self, state: &AppState) -> Result<(), ApiError> {
        let m = &self.entry.manifest;
        if m.permissions.contains(&Capability::Credentials) {
            Context::for_package(state, &m.id, &m.permissions)
                .clear_credential()
                .await?;
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
struct Event {
    at: String,
    id: String,
    event: String,
    success: bool,
}

#[derive(Default, Serialize, Deserialize)]
struct Store {
    sources: BTreeMap<String, Catalog>,
    installed: BTreeMap<String, Installation>,
    audit: VecDeque<Event>,
    #[serde(skip)]
    previous_spam: Option<antispam::Settings>,
}

impl Store {
    fn load(state: &AppState) -> Result<Self, ApiError> {
        let mut store: Self =
            services::read_json(&state.data_dir().join(STORE_FILE))?.unwrap_or_default();
        // L’instantané est fourni par Lavande, jamais par un paquet importé.
        store.sources.insert(OFFICIAL.into(), Catalog::bundled()?);
        store.previous_spam = store.spam_settings();
        Ok(store)
    }

    async fn save(
        &mut self,
        state: &AppState,
        id: &str,
        event: &str,
        success: bool,
    ) -> Result<(), ApiError> {
        self.audit.push_front(Event {
            at: Utc::now().to_rfc3339(),
            id: id.into(),
            event: event.into(),
            success,
        });
        self.audit.truncate(MAX_AUDIT);
        // L’autorisation et les réglages sont publiés ensemble, jamais au milieu
        // d’un envoi au démon local ou d’un déplacement IMAP déjà engagé.
        let current = self.spam_settings();
        let guard = if self.previous_spam != current {
            Some(state.rspamd_gate.write().await)
        } else {
            None
        };
        services::write_json(&state.data_dir().join(STORE_FILE), self)?;
        if guard.is_some() {
            self.previous_spam = current;
            state.spam_policy.changed(state);
        }
        Ok(())
    }

    fn snapshot(&self) -> Reply {
        let sources: Vec<_> = self.sources.values().map(|c| &c.source).collect();
        let available: Vec<_> = self
            .sources
            .values()
            .flat_map(|catalog| {
                catalog.items.iter().map(|item| json!({
            "sourceId": catalog.source.id, "manifest": item.manifest, "sha256": item.sha256
        }))
            })
            .collect();
        let installed: Vec<_> = self.installed.values().map(|i| &i.entry).collect();
        reply(
            json!({"sources":sources, "available":available, "installed":installed, "audit":self.audit}),
        )
    }

    fn lookup(&self, id: &str, digest: &str) -> Result<&Installation, ApiError> {
        self.installed
            .get(id)
            .filter(|i| i.entry.sha256 == digest && i.entry.manifest.id == id)
            .ok_or_else(changed)
    }

    fn check_source(&self, item: &Installed) -> Result<(), ApiError> {
        if let Some(id) = &item.source_id {
            if !self
                .sources
                .get(id)
                .is_some_and(|c| c.source.public_key == item.public_key)
            {
                return Err(conflict(
                    "La source de cette extension n’est plus autorisée.",
                ));
            }
        }
        Ok(())
    }

    async fn install(&mut self, state: &AppState, mut item: Installation) -> Result<(), ApiError> {
        let next = &item.entry;
        let id = &next.manifest.id;
        self.check_source(next)?;
        let event = if let Some(previous) = self.installed.get(id) {
            let old = &previous.entry;
            if old.public_key != next.public_key || old.source_id != next.source_id {
                return Err(conflict(
                    "Une autre source ou clé possède déjà cet identifiant.",
                ));
            }
            if !package::newer(&next.manifest.version, &old.manifest.version) {
                return Err(conflict(
                    "La nouvelle version doit être supérieure à la version installée.",
                ));
            }
            previous.revoke(state).await?;
            item.spam = previous.spam;
            "update"
        } else {
            if self.installed.len() >= MAX_INSTALLED {
                return Err(bad("Limite de 32 extensions atteinte."));
            }
            if next.source_id.is_some() {
                "install"
            } else {
                "install_file"
            }
        };
        let id = id.clone();
        self.installed.insert(id.clone(), item);
        self.save(state, &id, event, true).await
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "snake_case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    InspectSource {
        url: String,
    },
    AddSource {
        url: String,
        public_key: String,
    },
    RemoveSource {
        source_id: String,
    },
    Refresh {
        source_id: String,
    },
    InspectFile {
        file: String,
    },
    InstallFile {
        file: String,
        sha256: String,
        public_key: String,
    },
    Install {
        source_id: String,
        id: String,
        sha256: String,
    },
    Uninstall {
        id: String,
        sha256: String,
    },
    Enable {
        id: String,
        sha256: String,
        permissions: Vec<Capability>,
        enabled: bool,
    },
}

async fn snapshot(State(state): State<Arc<AppState>>) -> Result<Reply, ApiError> {
    Ok(Store::load(&state)?.snapshot())
}

async fn change(
    State(state): State<Arc<AppState>>,
    Extension(gate): Extension<Gate>,
    ApiJson(input): ApiJson<Value>,
) -> Result<Reply, ApiError> {
    let command =
        serde_json::from_value(input).map_err(|_| bad("Commande de boutique invalide."))?;
    if let Command::InspectSource { url } = command {
        return Ok(reply(json!(Catalog::download(&url, None).await?.source)));
    }
    let _guard = gate.lock().await;
    if let Command::InspectFile { file } = command {
        return Ok(reply(json!(
            Installation::inspect(file, None, None).await?.entry
        )));
    }
    let mut store = Store::load(&state)?;
    match command {
        Command::InspectSource { .. } | Command::InspectFile { .. } => unreachable!(),
        Command::AddSource { url, public_key } => {
            if store.sources.len() > MAX_SOURCES {
                return Err(bad("Limite de huit sources externes atteinte."));
            }
            let catalog = Catalog::download(&url, Some(&public_key)).await?;
            if store
                .sources
                .values()
                .any(|other| other.source.url == catalog.source.url)
            {
                return Err(conflict("Cette adresse est déjà enregistrée."));
            }
            store.sources.insert(catalog.source.id.clone(), catalog);
            store.save(&state, "store", "add_source", true).await?;
        }
        Command::Refresh { source_id } => {
            let current = &store.sources.get(&source_id).ok_or_else(changed)?.source;
            if let Some(url) = &current.url {
                let new = Catalog::download(url, Some(&current.public_key)).await?;
                if new.source.id != source_id {
                    return Err(changed());
                }
                store.sources.insert(source_id, new);
                store.save(&state, "store", "refresh", true).await?;
            }
        }
        Command::RemoveSource { source_id } => {
            if source_id == OFFICIAL || store.sources.remove(&source_id).is_none() {
                return Err(bad("Source absente ou protégée."));
            }
            for item in store
                .installed
                .values_mut()
                .filter(|i| i.entry.source_id.as_ref() == Some(&source_id))
            {
                item.entry.enabled = false;
            }
            store.save(&state, "store", "remove_source", true).await?;
            for item in store
                .installed
                .values()
                .filter(|i| i.entry.source_id.as_ref() == Some(&source_id))
            {
                item.revoke(&state).await?;
            }
        }
        Command::InstallFile {
            file,
            sha256,
            public_key,
        } => {
            if package::sha256(file.as_bytes()) != sha256 {
                return Err(changed());
            }
            let item = Installation::inspect(file, Some(&public_key), None).await?;
            store.install(&state, item).await?;
        }
        Command::Install {
            source_id,
            id,
            sha256,
        } => {
            let catalog = store.sources.get(&source_id).ok_or_else(changed)?;
            let (file, offer) = catalog.file(&id, &sha256).await?;
            let item =
                Installation::inspect(file, Some(&catalog.source.public_key), Some(source_id))
                    .await?;
            if offer.manifest != item.entry.manifest {
                return Err(conflict(
                    "Le manifeste du paquet ne correspond pas au catalogue.",
                ));
            }
            store.install(&state, item).await?;
        }
        Command::Uninstall { id, sha256 } => {
            store.lookup(&id, &sha256)?.revoke(&state).await?;
            store.installed.remove(&id);
            store.save(&state, &id, "uninstall", true).await?;
        }
        Command::Enable {
            id,
            sha256,
            permissions,
            enabled,
        } => {
            let item = store.lookup(&id, &sha256)?;
            if enabled {
                store.check_source(&item.entry)?;
                let package = item.verified()?;
                if package.manifest.permissions != permissions {
                    return Err(conflict("Les permissions ont changé."));
                }
                if !item.entry.enabled {
                    item.revoke(&state).await?;
                }
            }
            store
                .installed
                .get_mut(&id)
                .ok_or_else(changed)?
                .entry
                .enabled = enabled;
            store
                .save(
                    &state,
                    &id,
                    if enabled { "enable" } else { "disable" },
                    true,
                )
                .await?;
            if !enabled {
                store.lookup(&id, &sha256)?.revoke(&state).await?;
            }
        }
    }
    Ok(store.snapshot())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Invocation {
    sha256: String,
    request: Value,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum TextAction {
    Run { input: String },
}

// Les lecteurs et le compositeur n'ont besoin ni du catalogue ni d'un appel fournisseur.
async fn umbra_session(
    State(state): State<Arc<AppState>>,
    Extension(gate): Extension<Gate>,
) -> Result<Reply, ApiError> {
    let _guard = gate.lock().await;
    let mut store = Store::load(&state)?;
    let Some(item) = store.installed.get("umbra").filter(|i| i.entry.enabled) else {
        return Ok(reply(Value::Null));
    };
    let sha256 = item.entry.sha256.clone();
    let mut session = execute(
        &state,
        &mut store,
        "umbra",
        Invocation {
            sha256: sha256.clone(),
            request: json!({"action":"status"}),
        },
    )
    .await?;
    if let Some(fields) = session.as_object_mut() {
        fields.insert("sha256".into(), Value::String(sha256));
    }
    Ok(reply(session))
}

async fn execute(
    state: &AppState,
    store: &mut Store,
    id: &str,
    input: Invocation,
) -> Result<Value, ApiError> {
    let installed = store.lookup(id, &input.sha256)?;
    if !installed.entry.enabled {
        return Err(ApiError::new(
            StatusCode::FORBIDDEN,
            "extension",
            "Extension désactivée.",
        ));
    }
    store.check_source(&installed.entry)?;
    let package = installed.verified()?;
    let m = package.manifest;
    match m.panel {
        Panel::Rspamd {} => antispam::handle(state, store, input.request).await,
        Panel::Aliases {
            info_path,
            aliases_path,
            active_path,
        } => {
            // Seul le panneau Umbra signé par Lavande dispose des actions étendues.
            if id != "umbra"
                && !matches!(input.request["action"].as_str(),
                Some("status" | "connect" | "disconnect" | "set_active")
                | Some("list") if input.request.get("search").is_none())
            {
                return Err(bad("Action réservée au gestionnaire Umbra."));
            }
            let protocol = aliases::Protocol {
                info: &info_path,
                aliases: &aliases_path,
                active: &active_path,
            };
            aliases::handle(
                protocol,
                Context::for_package(state, id, &m.permissions),
                input.request,
            )
            .await
        }
        Panel::Template { template, .. } => {
            let input = text_input(input.request)?;
            Ok(json!({"output": template.replacen("{input}", &input, 1)}))
        }
        Panel::Wasm { .. } => {
            let input = text_input(input.request)?;
            let bytes = package.wasm.ok_or_else(changed)?;
            let output = tokio::task::spawn_blocking(move || sandbox::run(&bytes, &input))
                .await
                .map_err(|_| bad("Calcul WebAssembly interrompu."))??;
            Ok(json!({"output": output}))
        }
    }
}

fn text_input(request: Value) -> Result<String, ApiError> {
    let TextAction::Run { input } =
        serde_json::from_value(request).map_err(|_| bad("Action invalide."))?;
    if input.len() > 4096 {
        return Err(bad("Le texte dépasse 4 096 octets."));
    }
    Ok(input)
}

async fn invoke(
    State(state): State<Arc<AppState>>,
    Extension(gate): Extension<Gate>,
    Path(id): Path<String>,
    ApiJson(input): ApiJson<Invocation>,
) -> Result<Reply, ApiError> {
    let _guard = gate.lock().await;
    let mut store = Store::load(&state)?;
    let event = match input.request.get("action").and_then(Value::as_str) {
        Some("update") if id == "umbra" => "update_alias".to_owned(),
        Some(
            event @ ("inspect_alias" | "domains" | "create" | "filter" | "save_filter" | "logs"
            | "release" | "send"),
        ) if id == "umbra" => event.to_owned(),
        Some(
            event @ ("status" | "connect" | "disconnect" | "list" | "set_active" | "run" | "probe"
            | "settings" | "save"),
        ) => event.to_owned(),
        _ => "run".to_owned(),
    };
    let result = execute(&state, &mut store, &id, input).await;
    if store.installed.contains_key(&id) {
        store.save(&state, &id, &event, result.is_ok()).await?;
    }
    result.map(reply)
}
