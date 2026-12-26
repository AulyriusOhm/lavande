use super::*;

fn unsupported() -> ApiError {
    ApiError::bad_request("extension", "Fonction indisponible sur ce service d’alias.")
}

async fn info(connection: &Connection<'_>) -> Result<Info, ApiError> {
    discover(connection, INFO).await?.ok_or_else(unsupported)
}

pub(super) async fn inspect(connection: &Connection<'_>, id: &str) -> Result<Value, ApiError> {
    validate::id(id)?;
    let info = info(connection).await?;
    let alias = alias_request(connection, Method::GET, id, None).await?;
    let mut output = json!({"alias":alias});
    info.attach(&mut output);
    Ok(output)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Fallback {
    Forward,
    Quarantine,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Filter {
    enabled: bool,
    prompt: String,
    on_error: Fallback,
    threshold: f64,
    bypass_replies: bool,
}

impl Filter {
    fn valid(&self) -> bool {
        (0.05..=0.95).contains(&self.threshold)
            && self.prompt.chars().count() <= 4000
            && validate::multiline(&self.prompt)
    }
}

#[derive(Deserialize)]
struct FilterReply {
    action: String,
    #[serde(flatten)]
    filter: Filter,
}

pub(super) async fn filter(
    connection: &Connection<'_>,
    id: &str,
    change: Option<Filter>,
) -> Result<Value, ApiError> {
    validate::id(id)?;
    let (method, body) = if let Some(filter) = change {
        if !filter.valid() || (filter.enabled && filter.prompt.trim().is_empty()) {
            return Err(ApiError::bad_request(
                "extension",
                "Paramètres du filtre invalides.",
            ));
        }
        // Le PUT d’Umbra applique un patch au profil effectif de cet alias.
        // Omettre rules conserve les règles avancées, même héritées d’un profil partagé.
        let mut body = json!(filter);
        body["action"] = json!("quarantine");
        (Method::PUT, Some(body))
    } else {
        (Method::GET, None)
    };
    if !info(connection).await?.capabilities.llm_filter {
        return Err(unsupported());
    }
    let path = format!("/api/v1/umbra/aliases/{id}/filter");
    let result: FilterReply = request(connection, method, &path, body).await?;
    if result.action != "quarantine" || !result.filter.valid() {
        return Err(invalid_response());
    }
    Ok(json!(result.filter))
}

#[derive(Deserialize, Serialize)]
struct LogEntry {
    id: String,
    alias_id: String,
    alias_address: Option<String>,
    from: String,
    subject: String,
    received_at: String,
    decision: String,
    llm_reason: String,
    releasable: bool,
    released_at: Option<String>,
}

#[derive(Deserialize, Serialize)]
struct Logs {
    data: Vec<LogEntry>,
    next_cursor: Option<String>,
}

pub(super) async fn logs(
    connection: &Connection<'_>,
    cursor: Option<String>,
    decision: Option<String>,
    alias_id: Option<String>,
) -> Result<Value, ApiError> {
    let path = {
        let mut query = form_urlencoded::Serializer::new(String::new());
        query.append_pair("limit", "25");
        if let Some(cursor) = cursor {
            if !validate::cursor(&cursor) {
                return Err(ApiError::bad_request("extension", "Curseur invalide."));
            }
            query.append_pair("cursor", &cursor);
        }
        if let Some(decision) = decision {
            if !matches!(
                decision.as_str(),
                "forwarded" | "blocked" | "quarantined" | "error"
            ) {
                return Err(ApiError::bad_request("extension", "Décision invalide."));
            }
            query.append_pair("decision", &decision);
        }
        if let Some(id) = alias_id {
            validate::id(&id)?;
            query.append_pair("alias_id", &id);
        }
        format!("/api/v1/umbra/logs?{}", query.finish())
    };
    if !info(connection).await?.capabilities.filter_logs {
        return Err(unsupported());
    }
    let result: Logs = request(connection, Method::GET, &path, None).await?;
    if result
        .next_cursor
        .as_deref()
        .is_some_and(|c| !validate::cursor(c))
    {
        return Err(invalid_response());
    }
    Ok(json!(result))
}

#[derive(Deserialize)]
struct Release {
    id: String,
    released: bool,
    already_released: bool,
    delivered: u64,
}

pub(super) async fn release(connection: &Connection<'_>, id: &str) -> Result<Value, ApiError> {
    validate::id(id)?;
    let capabilities = info(connection).await?.capabilities;
    if !capabilities.filter_logs || !capabilities.quarantine {
        return Err(unsupported());
    }
    let path = format!("/api/v1/umbra/logs/{id}/release");
    let result: Release = request(connection, Method::POST, &path, None).await?;
    if result.id != id || !result.released || (!result.already_released && result.delivered == 0) {
        return Err(invalid_response());
    }
    Ok(json!({"released":true,"already_released":result.already_released}))
}

#[derive(Deserialize)]
struct Receipt {
    id: String,
    to: String,
}

#[derive(Deserialize)]
struct Deliveries {
    sent: Vec<Receipt>,
    failed: Vec<serde::de::IgnoredAny>,
}

pub(super) async fn send(
    connection: &Connection<'_>,
    id: &str,
    email: &str,
    to: &str,
    subject: &str,
    body: &str,
) -> Result<Value, ApiError> {
    validate::id(id)?;
    validate::line(subject, 512)?;
    if !validate::email(email)
        || !validate::recipient(to)
        || subject.trim().is_empty()
        || body.trim().is_empty()
        || body.len() > 20 * 1024
        || !validate::multiline(body)
    {
        return Err(ApiError::bad_request(
            "extension",
            "Message ou destinataire invalide.",
        ));
    }
    if !info(connection).await?.capabilities.compose {
        return Err(unsupported());
    }
    let alias = alias_request(connection, Method::GET, id, None).await?;
    if !alias.active || !alias.email.eq_ignore_ascii_case(email) {
        return Err(ApiError::conflict(
            "alias_inactive",
            "Alias modifié ou inactif. Message non envoyé.",
        ));
    }
    // Sans from_name, Umbra peut utiliser le vrai nom du titulaire du compte.
    let message =
        json!({"alias_id":id,"from_name":alias.email,"to":[to],"subject":subject,"body":body});
    let Data { data }: Data<Deliveries> = request(
        connection,
        Method::POST,
        "/api/v1/aliases/compose",
        Some(message),
    )
    .await?;
    if !data.failed.is_empty()
        || !matches!(data.sent.as_slice(), [receipt] if receipt.to.eq_ignore_ascii_case(to) && !receipt.id.trim().is_empty())
    {
        return Err(ApiError::gateway(
            "extension",
            "Envoi non confirmé. Vérifiez dans Umbra avant tout nouvel envoi.",
        ));
    }
    Ok(json!({"sent":true}))
}
