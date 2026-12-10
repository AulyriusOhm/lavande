//! `/api/health` côté serveur : la sonde de `mail-api` ne dit que la version,
//! alors qu'un client en mode `remote` doit savoir ce que cet hôte sait faire
//! (plan §7) avant de choisir ses écrans.
//!
//! La réponse remplace celle de `mail-api` : `axum` refuse d'enregistrer deux
//! handlers GET sur le même chemin (il panique, « Overlapping method route »),
//! donc `auth::require_session_or_token` répond lui-même avant de laisser la
//! requête atteindre le routeur — même effet, sans panic au démarrage.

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
            // Les jetons d'appareil et l'appairage existent sur cet hôte : le
            // client natif choisit l'appairage par code plutôt qu'OIDC sur cette
            // seule réponse (plan §7).
            "devices": true,
        },
    })
}
