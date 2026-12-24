//! Pilote Addy.io / Umbra. Aucun appel fournisseur lors du chargement du panneau.

use axum::http::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{Connection, Context};
use crate::error::ApiError;

pub(super) struct Protocol<'a> {
    pub info: &'a str,
    pub aliases: &'a str,
    pub active: &'a str,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Status,
    Connect {
        url: String,
        token: String,
    },
    Disconnect {
        binding: String,
    },
    List {
        binding: String,
        page: u32,
    },
    SetActive {
        binding: String,
        id: String,
        active: bool,
    },
}

fn bound(saved: Option<Connection<'_>>, binding: String) -> Result<Connection<'_>, ApiError> {
    saved.filter(|c| c.binding() == binding).ok_or_else(|| {
        ApiError::conflict(
            "extension",
            "Connexion modifiée. Actualisez les extensions.",
        )
    })
}

pub(super) async fn handle(
    protocol: Protocol<'_>,
    context: Context,
    request: Value,
) -> Result<Value, ApiError> {
    let action: Action = serde_json::from_value(request)
        .map_err(|_| ApiError::bad_request("extension", "Action d’alias invalide."))?;
    let saved = context.connection().await?;
    match action {
        Action::Status => Ok(json!(
            saved.map(|c| json!({"destination": c.destination(), "binding": c.binding()}))
        )),
        Action::Connect { url, token } => {
            if saved.is_some() {
                return Err(ApiError::conflict(
                    "extension",
                    "Déconnectez d’abord le service actuel.",
                ));
            }
            let connection = context.prepare(&url, token)?;
            let result = list(&protocol, &connection, 1).await?;
            connection.save().await?;
            Ok(result)
        }
        Action::Disconnect { binding } => {
            bound(saved, binding)?;
            context.clear_credential().await?;
            Ok(Value::Null)
        }
        Action::List { binding, page } => list(&protocol, &bound(saved, binding)?, page).await,
        Action::SetActive {
            binding,
            id,
            active,
        } => {
            set_active(protocol.active, &bound(saved, binding)?, &id, active).await?;
            Ok(json!({"id": id, "active": active}))
        }
    }
}

#[derive(Deserialize, Serialize)]
struct Alias {
    id: String,
    email: String,
    active: bool,
}

#[derive(Deserialize)]
struct Page {
    data: Vec<Alias>,
    meta: Option<PageMeta>,
    links: Option<Links>,
}

#[derive(Deserialize)]
struct PageMeta {
    last_page: Option<u32>,
}

#[derive(Deserialize)]
struct Links {
    next: Option<String>,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
struct Capabilities {
    llm_filter: bool,
    quarantine: bool,
    filter_logs: bool,
}

#[derive(Deserialize)]
struct Info {
    capabilities: Capabilities,
}

fn upstream_error(status: StatusCode) -> ApiError {
    let message = match status {
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => "Jeton refusé ou droits insuffisants.",
        StatusCode::TOO_MANY_REQUESTS => "Trop de requêtes. Réessayez plus tard.",
        _ if status.is_redirection() => "Redirection du fournisseur refusée.",
        _ => "Opération refusée par le fournisseur d’alias.",
    };
    ApiError::gateway("extension", message)
}

fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, ApiError> {
    serde_json::from_slice(bytes)
        .map_err(|_| ApiError::gateway("extension", "Réponse du service d’alias invalide."))
}

async fn list(
    protocol: &Protocol<'_>,
    connection: &Connection<'_>,
    page: u32,
) -> Result<Value, ApiError> {
    if page == 0 {
        return Err(ApiError::bad_request("extension", "Page invalide."));
    }
    let (status, body) = connection.request(Method::GET, protocol.info, None).await?;
    let (provider, capabilities) = match status {
        StatusCode::OK => ("Umbra", decode::<Info>(&body)?.capabilities),
        StatusCode::NOT_FOUND => ("Addy.io", Capabilities::default()),
        status => return Err(upstream_error(status)),
    };
    let path = format!(
        "{}?page%5Bnumber%5D={page}&page%5Bsize%5D=25",
        protocol.aliases
    );
    let (status, body) = connection.request(Method::GET, &path, None).await?;
    if status != StatusCode::OK {
        return Err(upstream_error(status));
    }
    let result: Page = decode(&body)?;
    // Ne jamais suivre les URL fournies par la pagination avec le jeton.
    let more = result.meta.and_then(|m| m.last_page).map_or_else(
        || result.links.and_then(|links| links.next).is_some(),
        |last| page < last,
    );
    Ok(json!({
        "destination": connection.destination(), "binding": connection.binding(), "provider": provider,
        "capabilities": capabilities, "aliases": result.data, "page": page, "more": more
    }))
}

async fn set_active(
    path: &str,
    connection: &Connection<'_>,
    id: &str,
    active: bool,
) -> Result<(), ApiError> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
    {
        return Err(ApiError::bad_request(
            "extension",
            "Identifiant d’alias invalide.",
        ));
    }
    let (status, _) = if active {
        connection
            .request(Method::POST, path, Some(json!({"id": id})))
            .await?
    } else {
        connection
            .request(Method::DELETE, &format!("{path}/{id}"), None)
            .await?
    };
    if !status.is_success() {
        return Err(upstream_error(status));
    }
    Ok(())
}
