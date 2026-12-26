//! Pilote Addy.io / Umbra. Aucun appel fournisseur lors du chargement du panneau.

mod umbra;
mod validate;

use axum::http::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use url::form_urlencoded;

use super::{package, Connection, Context};
use crate::error::ApiError;

const INFO: &str = "/api/v1/umbra/info";
const ALIASES: &str = "/api/v1/aliases";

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
        search: Option<String>,
    },
    SetActive {
        binding: String,
        id: String,
        active: bool,
    },
    InspectAlias {
        binding: String,
        id: String,
    },
    Domains {
        binding: String,
    },
    Create {
        binding: String,
        domain: String,
        local_part: Option<String>,
        description: String,
    },
    Update {
        binding: String,
        id: String,
        description: String,
    },
    Filter {
        binding: String,
        id: String,
    },
    SaveFilter {
        binding: String,
        id: String,
        filter: umbra::Filter,
    },
    Logs {
        binding: String,
        cursor: Option<String>,
        decision: Option<String>,
        alias_id: Option<String>,
    },
    Release {
        binding: String,
        id: String,
    },
    Send {
        binding: String,
        id: String,
        email: String,
        to: String,
        subject: String,
        body: String,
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
            let result = list(&protocol, &connection, 1, None).await?;
            connection.save().await?;
            Ok(result)
        }
        Action::Disconnect { binding } => {
            bound(saved, binding)?;
            context.clear_credential().await?;
            Ok(Value::Null)
        }
        Action::List {
            binding,
            page,
            search,
        } => list(&protocol, &bound(saved, binding)?, page, search).await,
        Action::SetActive {
            binding,
            id,
            active,
        } => {
            set_active(protocol.active, &bound(saved, binding)?, &id, active).await?;
            Ok(json!({"id": id, "active": active}))
        }
        // Ne pas extrapoler les nouvelles routes depuis des chemins fournis par un paquet.
        _ if protocol.info != INFO
            || protocol.aliases != ALIASES
            || protocol.active != "/api/v1/active-aliases" =>
        {
            Err(ApiError::bad_request(
                "extension",
                "Protocole d’alias incompatible.",
            ))
        }
        Action::InspectAlias { binding, id } => umbra::inspect(&bound(saved, binding)?, &id).await,
        Action::Domains { binding } => domains(&bound(saved, binding)?).await,
        Action::Create {
            binding,
            domain,
            local_part,
            description,
        } => {
            create(
                &bound(saved, binding)?,
                &domain,
                local_part.as_deref(),
                &description,
            )
            .await
        }
        Action::Update {
            binding,
            id,
            description,
        } => {
            let connection = bound(saved, binding)?;
            validate::id(&id)?;
            validate::description(&description)?;
            let body = json!({"description":description.trim()});
            let alias = alias_request(&connection, Method::PATCH, &id, Some(body)).await?;
            Ok(json!(alias))
        }
        Action::Filter { binding, id } => umbra::filter(&bound(saved, binding)?, &id, None).await,
        Action::SaveFilter {
            binding,
            id,
            filter,
        } => umbra::filter(&bound(saved, binding)?, &id, Some(filter)).await,
        Action::Logs {
            binding,
            cursor,
            decision,
            alias_id,
        } => umbra::logs(&bound(saved, binding)?, cursor, decision, alias_id).await,
        Action::Release { binding, id } => umbra::release(&bound(saved, binding)?, &id).await,
        Action::Send {
            binding,
            id,
            email,
            to,
            subject,
            body,
        } => umbra::send(&bound(saved, binding)?, &id, &email, &to, &subject, &body).await,
    }
}

#[derive(Deserialize, Serialize)]
struct Alias {
    id: String,
    email: String,
    active: bool,
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emails_forwarded: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emails_blocked: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emails_replied: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    emails_sent: Option<u64>,
    #[serde(skip_serializing)]
    deleted_at: Option<String>,
}

impl Alias {
    fn valid(&self) -> bool {
        self.deleted_at.is_none() && validate::id(&self.id).is_ok() && validate::email(&self.email)
    }
}

#[derive(Deserialize)]
struct Data<T> {
    data: T,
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
    #[serde(skip_deserializing)]
    compose: bool,
}

#[derive(Deserialize)]
struct Info {
    name: String,
    version: Option<String>,
    capabilities: Capabilities,
    llm_configured: Option<bool>,
    supported_filter_actions: Option<Vec<String>>,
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

fn invalid_response() -> ApiError {
    ApiError::gateway("extension", "Réponse du service d’alias invalide.")
}

fn decode<T: DeserializeOwned>(bytes: &[u8]) -> Result<T, ApiError> {
    serde_json::from_slice(bytes).map_err(|_| invalid_response())
}

async fn request<T: DeserializeOwned>(
    connection: &Connection<'_>,
    method: Method,
    path: &str,
    body: Option<Value>,
) -> Result<T, ApiError> {
    let (status, bytes) = connection.request(method, path, body).await?;
    if status != StatusCode::OK && !(path == ALIASES && status == StatusCode::CREATED) {
        return Err(upstream_error(status));
    }
    decode(&bytes)
}

async fn discover(connection: &Connection<'_>, path: &str) -> Result<Option<Info>, ApiError> {
    let (status, body) = connection.request(Method::GET, path, None).await?;
    match status {
        StatusCode::OK => {
            let mut info: Info = decode(&body)?;
            if info.name != "Umbra" {
                return Err(invalid_response());
            }
            info.capabilities.compose = info
                .version
                .as_deref()
                .is_some_and(|version| version == "0.10.0" || package::newer(version, "0.10.0"));
            if let Some(actions) = &info.supported_filter_actions {
                info.capabilities.llm_filter &= actions.iter().any(|a| a == "quarantine");
            }
            Ok(Some(info))
        }
        StatusCode::NOT_FOUND => Ok(None),
        status => Err(upstream_error(status)),
    }
}

async fn list(
    protocol: &Protocol<'_>,
    connection: &Connection<'_>,
    page: u32,
    search: Option<String>,
) -> Result<Value, ApiError> {
    if page == 0 {
        return Err(ApiError::bad_request("extension", "Page invalide."));
    }
    let path = {
        let mut query = form_urlencoded::Serializer::new(String::new());
        query
            .append_pair("page[number]", &page.to_string())
            .append_pair("page[size]", "25");
        if let Some(search) = search {
            validate::line(&search, 256)?;
            if !search.trim().is_empty() {
                query.append_pair("filter[search]", search.trim());
            }
        }
        format!("{}?{}", protocol.aliases, query.finish())
    };
    let info = discover(connection, protocol.info).await?;
    let result: Page = request(connection, Method::GET, &path, None).await?;
    // Ne jamais suivre les URL fournies par la pagination avec le jeton.
    let more = result.meta.and_then(|m| m.last_page).map_or_else(
        || result.links.and_then(|links| links.next).is_some(),
        |last| page < last,
    );
    let mut page = json!({
        "destination": connection.destination(), "binding": connection.binding(),
        "provider": if info.is_some() { "Umbra" } else { "Addy.io" },
        "aliases": result.data, "page": page, "more": more
    });
    if let Some(info) = info {
        info.attach(&mut page);
    } else {
        page["capabilities"] = json!(Capabilities::default());
    }
    Ok(page)
}

impl Info {
    fn attach(&self, output: &mut Value) {
        output["capabilities"] = json!(self.capabilities);
        if let Some(configured) = self.llm_configured {
            output["llm_configured"] = json!(configured);
        }
    }
}

async fn domains(connection: &Connection<'_>) -> Result<Value, ApiError> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Options {
        data: Vec<String>,
        default_alias_domain: Option<String>,
    }
    let options: Options = request(connection, Method::GET, "/api/v1/domain-options", None).await?;
    let domains: Vec<_> = options
        .data
        .into_iter()
        .filter(|d| validate::domain(d))
        .collect();
    let default = options
        .default_alias_domain
        .as_ref()
        .filter(|d| domains.contains(d))
        .or_else(|| domains.first())
        .ok_or_else(|| ApiError::gateway("extension", "Aucun domaine disponible."))?;
    Ok(json!({"domains":domains,"default_domain":default}))
}

async fn create(
    connection: &Connection<'_>,
    domain: &str,
    local_part: Option<&str>,
    description: &str,
) -> Result<Value, ApiError> {
    // Umbra traite la partie après « + » comme une extension à la réception.
    if !validate::domain(domain)
        || local_part.is_some_and(|part| part.contains('+') || !validate::local_part(part))
        || domain.len() + 1 + local_part.map_or(8, str::len) > 254
    {
        return Err(ApiError::bad_request(
            "extension",
            "Adresse d’alias invalide.",
        ));
    }
    validate::description(description)?;
    let mut body =
        json!({"domain":domain,"description":description.trim(),"format":"random_characters"});
    if let Some(part) = local_part {
        body["format"] = json!("custom");
        body["local_part"] = json!(part);
    }
    let Data { data: alias }: Data<Alias> =
        request(connection, Method::POST, ALIASES, Some(body)).await?;
    let (created, host) = alias.email.split_once('@').ok_or_else(invalid_response)?;
    if !alias.valid()
        || !host.eq_ignore_ascii_case(domain)
        || local_part.is_some_and(|part| !created.eq_ignore_ascii_case(part))
    {
        return Err(ApiError::gateway(
            "extension",
            "Adresse créée non confirmée. Vérifiez vos alias avant toute nouvelle création.",
        ));
    }
    Ok(json!(alias))
}

async fn alias_request(
    connection: &Connection<'_>,
    method: Method,
    id: &str,
    body: Option<Value>,
) -> Result<Alias, ApiError> {
    let Data { data: alias }: Data<Alias> =
        request(connection, method, &format!("{ALIASES}/{id}"), body).await?;
    if alias.id != id || !alias.valid() {
        return Err(invalid_response());
    }
    Ok(alias)
}

async fn set_active(
    path: &str,
    connection: &Connection<'_>,
    id: &str,
    active: bool,
) -> Result<(), ApiError> {
    validate::id(id)?;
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
