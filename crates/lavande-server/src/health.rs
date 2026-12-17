//! `/api/health` côté serveur : capacités de l'hôte (intercepté par
//! `auth::require_session_or_token` pour éviter un conflit de route avec `mail-api`).

use serde_json::{json, Value};

use crate::state::ServerState;

/// Tout ce que la sonde annonce est un booléen ou une chaîne : aucun secret,
/// aucun détail d'infrastructure, elle est joignable sans authentification.
pub fn payload(state: &ServerState) -> Value {
    json!({
        "status": "ok",
        "version": lavande_mail_api::VERSION,
        "public_url": &state.public_url,
        "oauth_providers": lavande_mail_api::oauth_flow::server_configured_providers(),
        "mode": "server",
        "capabilities": {
            "webmail": state.webmail,
            "oidc": state.oidc.is_some(),
            "local_auth": true,
            "devices": true,
        },
    })
}
