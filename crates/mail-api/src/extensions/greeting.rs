use super::{Capability, Context, Manifest, Module};
use crate::error::ApiError;
use serde::Deserialize;
use serde_json::{json, Value};

pub(super) fn module() -> Module {
    Module::new(
        Manifest {
            id: "greeting",
            name: "Exemple · Bonjour",
            api_version: 1,
            capabilities: &[Capability::Settings],
        },
        handle,
    )
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Read,
    Greet { name: String },
}

async fn handle(context: Context, action: Action) -> Result<Value, ApiError> {
    let name = match action {
        Action::Read => context.settings::<String>()?.unwrap_or_default(),
        Action::Greet { name } => {
            let name = name.trim().to_owned();
            if name.is_empty() || name.chars().count() > 64 {
                return Err(ApiError::bad_request("extension", "Prénom invalide."));
            }
            context.save_settings(&name)?;
            name
        }
    };
    Ok(json!({ "name": name, "message": format!("Bonjour {name} !") }))
}
