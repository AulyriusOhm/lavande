//! `/api/discover`: the `clientConfig v1.1` chain, so the front never asks the
//! user what the provider already publishes.

use std::sync::Arc;

use axum::extract::{Query, State};
use axum::routing::get;
use axum::{Json, Router};
use serde::Deserialize;

use crate::dto::DiscoverResponse;
use crate::error::ApiError;
use crate::state::AppState;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/api/discover", get(discover))
}

#[derive(Deserialize)]
struct DiscoverQuery {
    email: Option<String>,
}

async fn discover(
    State(state): State<Arc<AppState>>,
    Query(query): Query<DiscoverQuery>,
) -> Result<Json<DiscoverResponse>, ApiError> {
    let email = query.email.unwrap_or_default();
    let email = email.trim();
    let domain = domain(email)?;
    Ok(Json(state.discovery().discover(email, &domain).await))
}

/// The domain alone decides where the chain looks, so it is checked here.
fn domain(email: &str) -> Result<String, ApiError> {
    let invalid = || ApiError::bad_request("config", format!("adresse invalide : « {email} »"));
    let (local, raw_domain) = email.rsplit_once('@').ok_or_else(invalid)?;
    if local.is_empty() || email.contains(char::is_whitespace) {
        return Err(invalid());
    }
    let domain = raw_domain.trim_end_matches('.').to_ascii_lowercase();
    if !valid_hostname(&domain) {
        return Err(invalid());
    }
    Ok(domain)
}

fn valid_hostname(domain: &str) -> bool {
    if domain.is_empty() || domain.len() > 253 {
        return false;
    }
    domain.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
    })
}

#[cfg(test)]
mod tests {
    use super::domain;

    #[test]
    fn a_valid_domain_is_normalized() {
        assert_eq!(domain("Roman@Exemple.FR.").expect("domaine"), "exemple.fr");
        assert_eq!(
            domain("a@sub.exemple.fr").expect("domaine"),
            "sub.exemple.fr"
        );
    }

    #[test]
    fn dangerous_characters_and_bad_labels_are_refused() {
        for email in [
            "a@exemple.fr/path",
            "a@exemple.fr:8080",
            "a@exemple.fr?x=1",
            "a@exemple.fr#frag",
            "a@exemple..fr",
            "a@.exemple.fr",
            "a@-exemple.fr",
            "a@exemple-.fr",
            "a@exem_ple.fr",
        ] {
            assert!(domain(email).is_err(), "{email}");
        }
    }
}
