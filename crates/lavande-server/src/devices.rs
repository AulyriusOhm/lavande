//! Appareils et appairage (plan §5, Phase 2b) : le Webmail ou le démon émet un
//! code court, un client natif l'échange contre un jeton `lvd_…` qu'il garde
//! dans son coffre, et le Webmail peut révoquer cet appareil — ce qui ferme son
//! flux SSE dans la seconde.
//!
//! Ces routes vivent à côté de l'API de `mail-api`, derrière la même garde :
//! c'est elle qui pose le `AuthContext` lu ici, et l'`StreamTag` que la
//! révocation ferme.

use std::sync::Arc;
use std::time::{Duration, Instant};

use axum::extract::{Path, Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use rand::RngCore;
use serde::Deserialize;
use serde_json::{json, Value};

use lavande_mail_api::error::ApiError;

use crate::auth::{pkce, AuthContext, DEVICE_TOKEN_PREFIX};
use crate::db::{now_seconds, Device};
use crate::push;
use crate::state::ServerState;

/// Alphabet du code d'appairage : ni `I`, ni `L`, ni `O`, ni `0`, ni `1`. Le
/// code se lit à l'écran et se recopie sur un téléphone, deux caractères qui se
/// confondent y produisent un échec incompréhensible. 31 caractères, ce qui ne
/// divise pas 256 : le tirage rejette donc les octets hors alphabet plutôt que
/// de les ramener par modulo.
const PAIRING_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const PAIRING_CODE_LEN: usize = 6;

/// Trois minutes : le temps de lire un QR ou de recopier six caractères, pas
/// celui de laisser un code traîner dans un écran partagé.
const PAIRING_TTL: i64 = 180;

/// Un nom d'appareil est un libellé affiché dans une liste : au-delà, ce n'est
/// plus un nom.
const DEVICE_NAME_MAX: usize = 60;

/// Types d'appareil admis. Une chaîne inconnue est refusée plutôt que rangée
/// dans la liste : le client choisit sa présentation sur cette valeur.
const DEVICE_KINDS: [&str; 2] = ["pc", "android"];

/// Un corps de requête d'appareil tient dans cette taille : un topic de réveil ou
/// quelques champs d'appairage, jamais davantage.
const BODY_LIMIT: usize = 8 * 1024;

/// Plafond d'échecs d'appairage tolérés sur la fenêtre glissante : empêche la
/// force brute sur les codes à 6 caractères sans gêner une faute de frappe.
const PAIRING_MAX_FAILURES: usize = 10;
const PAIRING_WINDOW: Duration = Duration::from_secs(60);

pub fn router() -> Router<Arc<ServerState>> {
    Router::new()
        .route("/api/server/pairing/create", post(pairing_create))
        .route("/api/server/me", get(me))
        .route("/api/server/devices", get(devices))
        .route("/api/server/devices/current", get(current))
        .route("/api/server/devices/current/push", put(set_push_topic))
        .route("/api/server/devices/{id}", delete(revoke))
}

/// Émet un code d'appairage. Réservé au Webmail et au démon : un appareil déjà
/// appairé n'a pas à en émettre un autre.
async fn pairing_create(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    if let Some(AuthContext::Device { .. }) = request.extensions().get::<AuthContext>() {
        return reserved("émission d'un code d'appairage réservée au Webmail ou au jeton du démon");
    }
    let now = now_seconds();
    let expires_at = now + PAIRING_TTL;
    // Les codes que personne n'échange ne doivent pas s'accumuler : même
    // entretien opportuniste que la connexion Webmail. Un échec de purge
    // n'empêche pas d'émettre, il se rattrapera au prochain code.
    match state.db.purge_expired(now) {
        Ok(0) => {}
        Ok(purged) => tracing::debug!(purged, "codes et sessions périmés purgés"),
        Err(error) => tracing::warn!(error = %error, "purge de server.db en échec"),
    }
    let code = pairing_code();
    if let Err(error) = state
        .db
        .insert_pairing_code(&pkce::sha256_hex(&code), now, expires_at)
    {
        return ApiError::internal("auth", format!("code d'appairage non enregistré : {error}"))
            .into_response();
    }
    // Le code lui-même reste hors du journal : il vaut un appareil appairé.
    tracing::info!(expires_at, "code d'appairage émis");
    Json(json!({
        "code": code,
        "expires_at": expires_at,
        "ttl_seconds": PAIRING_TTL,
        "qr_payload": qr_payload(&state.public_url, &code),
    }))
    .into_response()
}

#[derive(Deserialize)]
pub(crate) struct RedeemBody {
    /// Tous facultatifs au sens de `serde` : chaque refus garde ainsi le même
    /// enveloppe `{error, kind}` que le reste de l'API, au lieu du rejet brut
    /// d'`axum`.
    code: Option<String>,
    name: Option<String>,
    kind: Option<String>,
}

/// Échange un code contre un jeton d'appareil. Sans authentification : c'est le
/// code, court et à usage unique, qui l'est. Montée par `auth::router()`, donc
/// hors de la garde.
pub(crate) async fn redeem(
    State(state): State<Arc<ServerState>>,
    Json(body): Json<RedeemBody>,
) -> Response {
    if pairing_rate_limited(&state) {
        return ApiError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "auth",
            "trop de tentatives d'appairage : patientez une minute avant de réessayer",
        )
        .into_response();
    }
    let code = body.code.as_deref().map(str::trim).unwrap_or_default();
    if code.is_empty() {
        return code_refused("code d'appairage manquant");
    }
    let name = body.name.as_deref().map(str::trim).unwrap_or_default();
    if name.is_empty() || name.chars().count() > DEVICE_NAME_MAX {
        return code_refused(format!(
            "nom d'appareil requis, {DEVICE_NAME_MAX} caractères au plus"
        ));
    }
    let kind = body.kind.as_deref().map(str::trim).unwrap_or_default();
    if !DEVICE_KINDS.contains(&kind) {
        return code_refused(format!(
            "type d'appareil inconnu : attendu {} ou {}",
            DEVICE_KINDS[0], DEVICE_KINDS[1]
        ));
    }
    // Le code est cherché en majuscules : le client peut l'afficher en
    // minuscules et l'utilisateur le recopier ainsi.
    let hash = pkce::sha256_hex(&code.to_ascii_uppercase());
    match state.db.take_pairing_code(&hash, now_seconds()) {
        Ok(true) => {}
        // Un seul message pour trois causes : inconnu, expiré, déjà consommé.
        // Distinguer dirait à qui essaie au hasard qu'un code a existé.
        Ok(false) => {
            record_pairing_failure(&state);
            return code_refused("code d'appairage inconnu, expiré ou déjà utilisé");
        }
        Err(error) => {
            return ApiError::internal("auth", format!("code d'appairage illisible : {error}"))
                .into_response()
        }
    }
    let device_id = pkce::random_hex(8);
    let device_token = format!("{DEVICE_TOKEN_PREFIX}{}", pkce::random_hex(32));
    if let Err(error) = state.db.insert_device(
        &device_id,
        name,
        kind,
        &pkce::sha256_hex(&device_token),
        now_seconds(),
    ) {
        return ApiError::internal("auth", format!("appareil non enregistré : {error}"))
            .into_response();
    }
    tracing::info!(device = %device_id, kind, "appareil appairé");
    Json(json!({
        "device_id": device_id,
        "device_token": device_token,
        "name": name,
        "kind": kind,
    }))
    .into_response()
}

/// Qui parle et sous quel mode. Un appareil n'apprend que lui-même, une session
/// retrouve son propriétaire, le démon n'a rien à déclarer.
async fn me(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    match request.extensions().get::<AuthContext>() {
        Some(AuthContext::Session { sub, email }) => Json(json!({
            "mode": "server",
            "auth": "session",
            "owner": { "sub": sub, "email": email },
        }))
        .into_response(),
        Some(AuthContext::Device { id }) => match state.db.device_by_id(id) {
            Ok(Some(device)) => Json(json!({
                "mode": "server",
                "auth": "device",
                "device": device_json(&device),
            }))
            .into_response(),
            Ok(None) => ApiError::internal(
                "auth",
                format!("appareil {id} authentifié mais absent de server.db"),
            )
            .into_response(),
            Err(error) => {
                ApiError::internal("auth", format!("appareil illisible : {error}")).into_response()
            }
        },
        None => Json(json!({ "mode": "server", "auth": "daemon" })).into_response(),
    }
}

/// Tous les appareils appairés, révoqués compris : le Webmail montre ce qui a
/// été appairé, pas seulement ce qui marche encore.
async fn devices(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    if let Some(AuthContext::Device { .. }) = request.extensions().get::<AuthContext>() {
        return reserved("liste des appareils réservée au Webmail ou au jeton du démon");
    }
    let devices = match state.db.list_devices() {
        Ok(devices) => devices,
        Err(error) => {
            return ApiError::internal("auth", format!("appareils illisibles : {error}"))
                .into_response()
        }
    };
    let devices: Vec<Value> = devices
        .iter()
        .map(|device| {
            json!({
                "id": device.id,
                "name": device.name,
                "kind": device.kind,
                "created_at": device.created_at,
                "last_seen_at": device.last_seen_at,
                "revoked_at": device.revoked_at,
            })
        })
        .collect();
    Json(json!({ "devices": devices })).into_response()
}

/// L'appareil qui parle : c'est lui qui se reconnaît, sans liste.
async fn current(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    let Some(AuthContext::Device { id }) = request.extensions().get::<AuthContext>() else {
        return reserved("route réservée à un jeton d'appareil");
    };
    match state.db.device_by_id(id) {
        Ok(Some(device)) => Json(device_json(&device)).into_response(),
        Ok(None) => {
            ApiError::internal("auth", format!("appareil {id} absent de server.db")).into_response()
        }
        Err(error) => {
            ApiError::internal("auth", format!("appareil illisible : {error}")).into_response()
        }
    }
}

/// Inscrit l'appareil au réveil push, ou l'en désinscrit avec `null`. Réservé
/// au jeton d'appareil : c'est le seul à connaître son topic, et un topic posé
/// par un autre client réveillerait un appareil qui n'a rien demandé.
async fn set_push_topic(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    let Some(AuthContext::Device { id }) = request.extensions().get::<AuthContext>() else {
        return reserved("réveil push réservé à un jeton d'appareil");
    };
    let id = id.clone();
    // Le contexte de la garde se lit dans les extensions, donc avant le corps :
    // la route prend le corps à la main plutôt qu'en extracteur, qui l'aurait
    // consommé sans elle.
    let body = match json_body(request).await {
        Ok(body) => body,
        Err(error) => return error.into_response(),
    };
    let topic = match body.get("topic") {
        None => {
            return ApiError::bad_request("config", "il manque « topic » (chaîne ou null)")
                .into_response()
        }
        Some(Value::Null) => None,
        Some(Value::String(topic)) => {
            let topic = topic.trim();
            if !push::valid_topic(topic) {
                return ApiError::bad_request(
                    "config",
                    format!(
                        "topic de réveil invalide : {} à {} caractères parmi A-Z, a-z, 0-9, « _ » et « - »",
                        push::TOPIC_MIN, push::TOPIC_MAX
                    ),
                )
                .into_response();
            }
            Some(topic.to_string())
        }
        Some(_) => {
            return ApiError::bad_request("config", "« topic » doit être une chaîne ou null")
                .into_response()
        }
    };
    match state.db.set_device_push_topic(&id, topic.as_deref()) {
        Ok(true) => {}
        Ok(false) => {
            return ApiError::internal("auth", format!("appareil {id} absent de server.db"))
                .into_response()
        }
        Err(error) => {
            return ApiError::internal("auth", format!("topic de réveil non enregistré : {error}"))
                .into_response()
        }
    }
    // Le topic n'est pas journalisé : il vaut la capacité de réveiller
    // l'appareil, et une ligne de journal survit à la révocation.
    tracing::info!(device = %id, subscribed = topic.is_some(), "réveil push réglé");
    StatusCode::NO_CONTENT.into_response()
}

/// Révoque un appareil : son jeton cesse d'ouvrir l'API **et** ses flux SSE
/// ouverts se terminent. Les deux ensemble, sans quoi un client déjà connecté
/// continuerait de recevoir le courrier jusqu'à sa prochaine requête.
async fn revoke(
    State(state): State<Arc<ServerState>>,
    Path(id): Path<String>,
    request: Request,
) -> Response {
    if let Some(AuthContext::Device { .. }) = request.extensions().get::<AuthContext>() {
        return reserved("révocation réservée au Webmail ou au jeton du démon");
    }
    match state.db.revoke_device(&id, now_seconds()) {
        Ok(true) => {}
        Ok(false) => {
            return ApiError::new(
                StatusCode::NOT_FOUND,
                "config",
                format!("appareil inconnu : {id}"),
            )
            .into_response()
        }
        Err(error) => {
            return ApiError::internal("auth", format!("appareil non révoqué : {error}"))
                .into_response()
        }
    }
    state.mail.events().close_tag(&id);
    tracing::info!(device = %id, "appareil révoqué, flux SSE fermés");
    StatusCode::NO_CONTENT.into_response()
}

/// `qr_payload` est le contenu exact du QR : deux clés, dans cet ordre, pour que
/// le client puisse l'afficher tel quel ou le comparer sans renormaliser du
/// JSON. Les valeurs passent par `serde_json` pour l'échappement.
fn qr_payload(public_url: &str, code: &str) -> String {
    let server = public_url.trim_end_matches('/');
    format!(
        "{{\"server\":{},\"code\":{}}}",
        Value::String(server.to_string()),
        Value::String(code.to_string()),
    )
}

fn pairing_code() -> String {
    let mut code = String::with_capacity(PAIRING_CODE_LEN);
    while code.len() < PAIRING_CODE_LEN {
        let mut byte = [0u8; 1];
        rand::thread_rng().fill_bytes(&mut byte);
        // Échantillonnage par rejet : un modulo sur 256 favoriserait les
        // premiers caractères de l'alphabet, donc les premiers tirages.
        if let Some(character) = PAIRING_ALPHABET.get(usize::from(byte[0])) {
            code.push(*character as char);
        }
    }
    code
}

fn device_json(device: &Device) -> Value {
    json!({
        "id": device.id,
        "name": device.name,
        "kind": device.kind,
        "created_at": device.created_at,
        "last_seen_at": device.last_seen_at,
        "push_topic": device.push_topic,
    })
}

/// Refus d'une route réservée : `403` de nature `auth`, comme le reste de la
/// garde — le client sait qu'il est authentifié, mais pas pour cela.
fn reserved(message: &str) -> Response {
    ApiError::new(StatusCode::FORBIDDEN, "auth", message).into_response()
}

/// Corps JSON lu à la main, borné à ce qu'une requête de réglage peut porter :
/// une route qui lit ses extensions doit renoncer à l'extracteur `Json`, et le
/// faire sans borne reviendrait à lire un corps arbitraire en mémoire.
async fn json_body(request: Request) -> Result<Value, ApiError> {
    let bytes = axum::body::to_bytes(request.into_body(), BODY_LIMIT)
        .await
        .map_err(|error| ApiError::bad_request("config", format!("corps illisible : {error}")))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| ApiError::bad_request("config", format!("corps JSON invalide : {error}")))
}

/// Refus d'appairage : `400` de nature `config`, la forme que le client natif
/// affiche directement à l'utilisateur.
fn code_refused(message: impl Into<String>) -> Response {
    ApiError::bad_request("config", message).into_response()
}

fn pairing_rate_limited(state: &ServerState) -> bool {
    let now = Instant::now();
    let mut attempts = state
        .pairing_failures
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    while attempts
        .front()
        .is_some_and(|at| now.duration_since(*at) >= PAIRING_WINDOW)
    {
        attempts.pop_front();
    }
    attempts.len() >= PAIRING_MAX_FAILURES
}

fn record_pairing_failure(state: &ServerState) {
    let now = Instant::now();
    let mut attempts = state
        .pairing_failures
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    while attempts
        .front()
        .is_some_and(|at| now.duration_since(*at) >= PAIRING_WINDOW)
    {
        attempts.pop_front();
    }
    attempts.push_back(now);
}

#[cfg(test)]
mod tests {
    use super::{pairing_code, qr_payload, PAIRING_ALPHABET, PAIRING_CODE_LEN, PAIRING_TTL};
    use crate::auth::{pkce, DEVICE_TOKEN_PREFIX};

    /// Le format d'un jeton d'appareil est un contrat : 32 octets aléatoires en
    /// hexadécimal après `lvd_`, soit 68 caractères, tous recopiables.
    #[test]
    fn un_jeton_d_appareil_a_la_forme_attendue() {
        let token = format!("{DEVICE_TOKEN_PREFIX}{}", pkce::random_hex(32));
        assert!(token.starts_with("lvd_"), "{token}");
        let random = &token[DEVICE_TOKEN_PREFIX.len()..];
        assert_eq!(random.len(), 64);
        assert!(random.chars().all(|c| c.is_ascii_hexdigit()), "{token}");
        assert_ne!(
            token,
            format!("{DEVICE_TOKEN_PREFIX}{}", pkce::random_hex(32)),
            "deux jetons ne se ressemblent pas"
        );
    }

    /// L'identifiant voyage dans une URL de révocation : 16 caractères
    /// hexadécimaux, sans tiret ni échappement.
    #[test]
    fn un_identifiant_d_appareil_tient_dans_une_url() {
        let id = pkce::random_hex(8);
        assert_eq!(id.len(), 16);
        assert!(id.chars().all(|c| c.is_ascii_hexdigit()), "{id}");
    }

    /// Le code se lit à l'écran : six caractères de l'alphabet sans ambiguïté,
    /// donc jamais `I`, `L`, `O`, `0` ni `1`.
    #[test]
    fn un_code_d_appairage_evite_les_caracteres_ambigus() {
        assert_eq!(PAIRING_ALPHABET, b"ABCDEFGHJKMNPQRSTUVWXYZ23456789");
        assert_eq!(PAIRING_ALPHABET.len(), 31);
        for _ in 0..64 {
            let code = pairing_code();
            assert_eq!(code.len(), PAIRING_CODE_LEN);
            for character in code.chars() {
                assert!(
                    PAIRING_ALPHABET.contains(&(character as u8)),
                    "{character} hors de l'alphabet"
                );
                assert!(!"ILO01".contains(character), "{character} est ambigu");
            }
        }
    }

    /// Trois minutes : le contrat du client, qui affiche le compte à rebours.
    #[test]
    fn un_code_d_appairage_vit_trois_minutes() {
        assert_eq!(PAIRING_TTL, 180);
    }

    /// Le QR porte exactement deux clés, dans cet ordre : le client peut le
    /// comparer sans renormaliser du JSON, et le serveur public y est sans
    /// barre finale.
    #[test]
    fn le_qr_porte_le_serveur_et_le_code() {
        assert_eq!(
            qr_payload("https://lavande.int.lanro.eu/", "ABC234"),
            "{\"server\":\"https://lavande.int.lanro.eu\",\"code\":\"ABC234\"}"
        );
    }
}
