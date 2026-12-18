//! Authentification locale intégrée (auto-hébergement sans SSO externe) :
//! premier lancement (`POST /auth/setup`), connexion mot de passe Argon2id +
//! TOTP 2FA (`POST /auth/local/login`), et gestion du mot de passe / TOTP
//! (`/api/server/auth/*`).
//!
//! Invariant de sécurité : si OIDC est configuré sur l'hôte, `POST /auth/setup`
//! est toujours refusé (`403`) — une instance protégée par Authentik/Authelia ne
//! peut jamais être prise de contrôle par un appel au setup local.

use std::sync::Arc;
use std::time::Duration;

use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::SaltString;
use argon2::{Algorithm, Argon2, Params, PasswordHash, PasswordHasher, PasswordVerifier, Version};
use axum::extract::{Request, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::json;

use lavande_mail_api::error::ApiError;

use crate::auth::{
    client_ip, cookie, pkce, session_cookie, totp, AuthContext, ClientIp, SESSION_COOKIE,
    SESSION_TTL,
};
use crate::db::now_seconds;
use crate::state::ServerState;

const PASSWORD_MIN_LEN: usize = 10;
const PASSWORD_MAX_LEN: usize = 256;
const EMAIL_MAX_LEN: usize = 254;

/// Plafond d'échecs de connexion locale sur fenêtre glissante : bloque la force
/// brute sans verrouiller le propriétaire sur une faute de frappe.
const LOGIN_MAX_FAILURES: usize = 8;
const LOGIN_WINDOW: Duration = Duration::from_secs(300);

/// Routes publiques montées hors middleware d'authentification (dans `auth::router`).
pub fn public_router() -> Router<Arc<ServerState>> {
    Router::new()
        .route("/auth/status", get(status))
        .route("/auth/setup", post(setup))
        .route("/auth/local/login", post(local_login))
}

/// Routes protégées montées derrière `require_session_or_token`.
pub fn api_router() -> Router<Arc<ServerState>> {
    Router::new()
        .route("/api/server/auth/local", get(local_info))
        .route("/api/server/auth/password", post(change_password))
        .route("/api/server/auth/totp/setup", post(totp_setup))
        .route("/api/server/auth/totp/enable", post(totp_enable))
        .route("/api/server/auth/totp/disable", post(totp_disable))
}

/// État d'authentification vu par le Webmail (public, sans secret).
async fn status(State(state): State<Arc<ServerState>>, headers: HeaderMap) -> Response {
    let now = now_seconds();
    let session = cookie(&headers, SESSION_COOKIE).and_then(|token| {
        state
            .db
            .session(&pkce::sha256_hex(&token), now)
            .ok()
            .flatten()
    });
    let local = match state.db.local_auth() {
        Ok(row) => row,
        Err(error) => {
            return ApiError::internal("store", format!("lecture auth locale : {error}"))
                .into_response();
        }
    };
    let oidc_enabled = state.oidc.is_some();
    let local_enabled = local.is_some();
    let setup_required = !oidc_enabled && !local_enabled;
    let totp_required = local.as_ref().is_some_and(|row| row.totp_enabled);

    let mut payload = json!({
        "authenticated": session.is_some(),
        "setup_required": setup_required,
        "local_enabled": local_enabled,
        "oidc_enabled": oidc_enabled,
        "totp_required": totp_required,
    });
    if let Some(session) = session {
        payload["email"] = json!(session.email);
    }
    Json(payload).into_response()
}

#[derive(Deserialize)]
struct SetupBody {
    email: Option<String>,
    password: Option<String>,
}

/// Création du compte propriétaire au premier démarrage (quand ni OIDC ni compte
/// local ne sont configurés).
async fn setup(State(state): State<Arc<ServerState>>, Json(body): Json<SetupBody>) -> Response {
    if state.oidc.is_some() {
        return ApiError::new(
            StatusCode::FORBIDDEN,
            "auth",
            "authentification OIDC déjà active sur ce serveur",
        )
        .into_response();
    }
    let email = match validate_email(body.email.as_deref()) {
        Ok(email) => email,
        Err(msg) => return ApiError::new(StatusCode::BAD_REQUEST, "config", msg).into_response(),
    };
    let password = match validate_password(body.password.as_deref()) {
        Ok(password) => password,
        Err(msg) => return ApiError::new(StatusCode::BAD_REQUEST, "config", msg).into_response(),
    };

    // Vérification rapide avant le coût Argon2id.
    match state.db.local_auth() {
        Ok(Some(_)) => {
            return ApiError::new(
                StatusCode::CONFLICT,
                "auth",
                "ce serveur dispose déjà d'un compte propriétaire",
            )
            .into_response();
        }
        Ok(None) => {}
        Err(error) => {
            return ApiError::internal("store", format!("vérification auth locale : {error}"))
                .into_response();
        }
    }

    let hash = match hash_password(password).await {
        Ok(hash) => hash,
        Err(error) => {
            return ApiError::internal("auth", format!("hachage du mot de passe : {error}"))
                .into_response();
        }
    };

    let now = now_seconds();
    match state.db.create_local_auth(&email, &hash, now) {
        Ok(true) => {}
        Ok(false) => {
            return ApiError::new(
                StatusCode::CONFLICT,
                "auth",
                "ce serveur dispose déjà d'un compte propriétaire",
            )
            .into_response();
        }
        Err(error) => {
            return ApiError::internal("store", format!("enregistrement auth locale : {error}"))
                .into_response();
        }
    }

    tracing::info!(%email, "compte propriétaire local initialisé");
    open_local_session(&state, &email, false, StatusCode::CREATED)
}

#[derive(Deserialize)]
struct LocalLoginBody {
    password: Option<String>,
    totp_code: Option<String>,
}

/// Connexion locale : mot de passe Argon2id + code TOTP si la 2FA est activée.
async fn local_login(
    State(state): State<Arc<ServerState>>,
    ClientIp(ip): ClientIp,
    Json(body): Json<LocalLoginBody>,
) -> Response {
    if login_rate_limited(&state, &ip) {
        return too_many_login_attempts();
    }
    let Some(password) = body.password.filter(|p| !p.is_empty()) else {
        return ApiError::new(StatusCode::BAD_REQUEST, "config", "mot de passe requis")
            .into_response();
    };
    let row = match state.db.local_auth() {
        Ok(Some(row)) => row,
        Ok(None) => {
            return ApiError::new(
                StatusCode::NOT_FOUND,
                "auth",
                "authentification locale non configurée sur ce serveur",
            )
            .into_response();
        }
        Err(error) => {
            return ApiError::internal("store", format!("lecture auth locale : {error}"))
                .into_response();
        }
    };

    let valid = match verify_password(password, row.password_hash.clone()).await {
        Ok(valid) => valid,
        Err(error) => {
            return ApiError::internal("auth", format!("vérification du mot de passe : {error}"))
                .into_response();
        }
    };
    if !valid {
        record_login_failure(&state, &ip);
        return ApiError::new(StatusCode::UNAUTHORIZED, "auth", "mot de passe incorrect")
            .into_response();
    }

    if row.totp_enabled {
        let secret = match row.totp_secret.as_deref() {
            Some(s) => s,
            None => {
                return ApiError::internal("auth", "secret TOTP manquant").into_response();
            }
        };
        let code = body.totp_code.as_deref().map(str::trim).unwrap_or("");
        if code.is_empty() {
            return ApiError::new(
                StatusCode::UNAUTHORIZED,
                "totp_required",
                "code d'authentification à deux facteurs requis",
            )
            .into_response();
        }
        let now = now_seconds().max(0) as u64;
        if !totp::verify_code(secret, code, now) {
            record_login_failure(&state, &ip);
            return ApiError::new(
                StatusCode::UNAUTHORIZED,
                "auth",
                "code d'authentification à deux facteurs invalide",
            )
            .into_response();
        }
    }

    tracing::info!(email = %row.email, "session Webmail locale ouverte");
    open_local_session(&state, &row.email, row.totp_enabled, StatusCode::OK)
}

/// Infos du compte local pour l'écran Réglages → Sécurité.
async fn local_info(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    if let Some(AuthContext::Device { .. }) = request.extensions().get::<AuthContext>() {
        return reserved();
    }
    match state.db.local_auth() {
        Ok(Some(row)) => Json(json!({
            "configured": true,
            "email": row.email,
            "totp_enabled": row.totp_enabled,
        }))
        .into_response(),
        Ok(None) => Json(json!({
            "configured": false,
            "totp_enabled": false,
        }))
        .into_response(),
        Err(error) => {
            ApiError::internal("store", format!("lecture auth locale : {error}")).into_response()
        }
    }
}

#[derive(Deserialize)]
struct ChangePasswordBody {
    current_password: Option<String>,
    new_password: Option<String>,
}

async fn change_password(
    State(state): State<Arc<ServerState>>,
    headers: HeaderMap,
    request: Request,
) -> Response {
    if let Some(AuthContext::Device { .. }) = request.extensions().get::<AuthContext>() {
        return reserved();
    }
    let ip = client_ip(&headers, request.extensions());
    if login_rate_limited(&state, &ip) {
        return too_many_login_attempts();
    }
    let body: ChangePasswordBody = match extract_json(request).await {
        Ok(b) => b,
        Err(err) => return err.into_response(),
    };
    let Some(current) = body.current_password.filter(|p| !p.is_empty()) else {
        return ApiError::new(
            StatusCode::BAD_REQUEST,
            "config",
            "mot de passe actuel requis",
        )
        .into_response();
    };
    let new_password = match validate_password(body.new_password.as_deref()) {
        Ok(p) => p,
        Err(msg) => return ApiError::new(StatusCode::BAD_REQUEST, "config", msg).into_response(),
    };
    let row = match state.db.local_auth() {
        Ok(Some(row)) => row,
        Ok(None) => {
            return ApiError::new(
                StatusCode::NOT_FOUND,
                "auth",
                "authentification locale non configurée",
            )
            .into_response();
        }
        Err(error) => {
            return ApiError::internal("store", format!("lecture auth locale : {error}"))
                .into_response();
        }
    };
    let valid = match verify_password(current, row.password_hash).await {
        Ok(v) => v,
        Err(error) => {
            return ApiError::internal("auth", format!("vérification du mot de passe : {error}"))
                .into_response();
        }
    };
    if !valid {
        record_login_failure(&state, &ip);
        return ApiError::new(
            StatusCode::UNAUTHORIZED,
            "auth",
            "mot de passe actuel incorrect",
        )
        .into_response();
    }
    let hash = match hash_password(new_password).await {
        Ok(h) => h,
        Err(error) => {
            return ApiError::internal("auth", format!("hachage du mot de passe : {error}"))
                .into_response();
        }
    };
    if let Err(error) = state.db.update_local_password(&hash, now_seconds()) {
        return ApiError::internal("store", format!("mise à jour du mot de passe : {error}"))
            .into_response();
    }
    let current_hash = cookie(&headers, SESSION_COOKIE).map(|t| pkce::sha256_hex(&t));
    if let Err(error) = state.db.delete_other_sessions(current_hash.as_deref()) {
        tracing::warn!(error = %error, "autres sessions non révoquées");
    }
    tracing::info!("mot de passe maître mis à jour");
    StatusCode::NO_CONTENT.into_response()
}

/// Génère un secret TOTP en attente de confirmation (la 2FA ne s'active qu'après
/// validation d'un premier code à 6 chiffres via `/api/server/auth/totp/enable`).
async fn totp_setup(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    if let Some(AuthContext::Device { .. }) = request.extensions().get::<AuthContext>() {
        return reserved();
    }
    let row = match state.db.local_auth() {
        Ok(Some(row)) => row,
        Ok(None) => {
            return ApiError::new(
                StatusCode::NOT_FOUND,
                "auth",
                "authentification locale non configurée",
            )
            .into_response();
        }
        Err(error) => {
            return ApiError::internal("store", format!("lecture auth locale : {error}"))
                .into_response();
        }
    };
    if row.totp_enabled {
        return ApiError::new(
            StatusCode::CONFLICT,
            "config",
            "la double authentification TOTP est déjà active",
        )
        .into_response();
    }
    let secret = totp::generate_secret();
    let uri = totp::otpauth_uri(&row.email, &secret);
    if let Err(error) = state.db.set_local_totp_pending(&secret, now_seconds()) {
        return ApiError::internal("store", format!("enregistrement secret TOTP : {error}"))
            .into_response();
    }
    Json(json!({
        "secret": secret,
        "otpauth_uri": uri,
    }))
    .into_response()
}

#[derive(Deserialize)]
struct TotpEnableBody {
    code: Option<String>,
}

async fn totp_enable(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    if let Some(AuthContext::Device { .. }) = request.extensions().get::<AuthContext>() {
        return reserved();
    }
    let body: TotpEnableBody = match extract_json(request).await {
        Ok(b) => b,
        Err(err) => return err.into_response(),
    };
    let code = body.code.as_deref().map(str::trim).unwrap_or("");
    if code.is_empty() {
        return ApiError::new(
            StatusCode::BAD_REQUEST,
            "config",
            "code à 6 chiffres requis",
        )
        .into_response();
    }
    let row = match state.db.local_auth() {
        Ok(Some(row)) => row,
        Ok(None) => {
            return ApiError::new(
                StatusCode::NOT_FOUND,
                "auth",
                "authentification locale non configurée",
            )
            .into_response();
        }
        Err(error) => {
            return ApiError::internal("store", format!("lecture auth locale : {error}"))
                .into_response();
        }
    };
    let Some(secret) = row.totp_secret.as_deref() else {
        return ApiError::new(
            StatusCode::BAD_REQUEST,
            "config",
            "aucune configuration TOTP en cours : lancez d'abord /api/server/auth/totp/setup",
        )
        .into_response();
    };
    let now = now_seconds().max(0) as u64;
    if !totp::verify_code(secret, code, now) {
        return ApiError::new(
            StatusCode::BAD_REQUEST,
            "auth",
            "code TOTP invalide : vérifiez l'heure de votre appareil et réessayez",
        )
        .into_response();
    }
    if let Err(error) = state.db.enable_local_totp(now_seconds()) {
        return ApiError::internal("store", format!("activation TOTP : {error}")).into_response();
    }
    tracing::info!("double authentification TOTP activée");
    Json(json!({ "totp_enabled": true })).into_response()
}

#[derive(Deserialize)]
struct TotpDisableBody {
    password: Option<String>,
}

async fn totp_disable(State(state): State<Arc<ServerState>>, request: Request) -> Response {
    if let Some(AuthContext::Device { .. }) = request.extensions().get::<AuthContext>() {
        return reserved();
    }
    let ip = client_ip(request.headers(), request.extensions());
    if login_rate_limited(&state, &ip) {
        return too_many_login_attempts();
    }
    let body: TotpDisableBody = match extract_json(request).await {
        Ok(b) => b,
        Err(err) => return err.into_response(),
    };
    let Some(password) = body.password.filter(|p| !p.is_empty()) else {
        return ApiError::new(
            StatusCode::BAD_REQUEST,
            "config",
            "mot de passe requis pour désactiver la 2FA",
        )
        .into_response();
    };
    let row = match state.db.local_auth() {
        Ok(Some(row)) => row,
        Ok(None) => {
            return ApiError::new(
                StatusCode::NOT_FOUND,
                "auth",
                "authentification locale non configurée",
            )
            .into_response();
        }
        Err(error) => {
            return ApiError::internal("store", format!("lecture auth locale : {error}"))
                .into_response();
        }
    };
    let valid = match verify_password(password, row.password_hash).await {
        Ok(v) => v,
        Err(error) => {
            return ApiError::internal("auth", format!("vérification du mot de passe : {error}"))
                .into_response();
        }
    };
    if !valid {
        record_login_failure(&state, &ip);
        return ApiError::new(StatusCode::UNAUTHORIZED, "auth", "mot de passe incorrect")
            .into_response();
    }
    if let Err(error) = state.db.disable_local_totp(now_seconds()) {
        return ApiError::internal("store", format!("désactivation TOTP : {error}"))
            .into_response();
    }
    tracing::info!("double authentification TOTP désactivée");
    Json(json!({ "totp_enabled": false })).into_response()
}

fn open_local_session(
    state: &ServerState,
    email: &str,
    totp_enabled: bool,
    status: StatusCode,
) -> Response {
    let token = pkce::random_token(32);
    let now = now_seconds();
    if let Err(error) = state.db.insert_session(
        &pkce::sha256_hex(&token),
        "local",
        email,
        now,
        now + SESSION_TTL,
    ) {
        tracing::error!(error = %error, "session locale non enregistrée");
        return ApiError::internal("store", "session Webmail non enregistrée").into_response();
    }
    let secure = state.public_url.starts_with("https://");
    (
        status,
        [(
            header::SET_COOKIE,
            session_cookie(&token, SESSION_TTL, secure),
        )],
        Json(json!({
            "email": email,
            "totp_enabled": totp_enabled,
        })),
    )
        .into_response()
}

fn reserved() -> Response {
    ApiError::new(
        StatusCode::FORBIDDEN,
        "auth",
        "gestion de l'authentification locale réservée au Webmail ou au jeton du démon",
    )
    .into_response()
}

fn validate_email(input: Option<&str>) -> Result<String, &'static str> {
    let email = input.map(str::trim).unwrap_or("");
    if email.is_empty() || email.len() > EMAIL_MAX_LEN || !email.contains('@') {
        return Err("adresse e-mail invalide");
    }
    Ok(email.to_string())
}

fn validate_password(input: Option<&str>) -> Result<String, &'static str> {
    let password = input.unwrap_or("");
    if password.chars().count() < PASSWORD_MIN_LEN {
        return Err("le mot de passe doit contenir au moins 10 caractères");
    }
    if password.len() > PASSWORD_MAX_LEN {
        return Err("le mot de passe est trop long (256 octets maximum)");
    }
    Ok(password.to_string())
}

/// Paramètres Argon2id explicites (seuil OWASP : 19 Mio, 2 passes, 1 thread).
const ARGON2_M_COST_KIB: u32 = 19_456;
const ARGON2_T_COST: u32 = 2;
const ARGON2_P_COST: u32 = 1;

async fn hash_password(password: String) -> Result<String, String> {
    tokio::task::spawn_blocking(move || {
        let salt = SaltString::generate(&mut OsRng);
        let params = Params::new(ARGON2_M_COST_KIB, ARGON2_T_COST, ARGON2_P_COST, None)
            .map_err(|e| e.to_string())?;
        Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
            .hash_password(password.as_bytes(), &salt)
            .map(|h| h.to_string())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn verify_password(password: String, hash: String) -> Result<bool, String> {
    tokio::task::spawn_blocking(move || {
        let parsed = PasswordHash::new(&hash).map_err(|e| e.to_string())?;
        Ok(Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok())
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn extract_json<T: serde::de::DeserializeOwned>(request: Request) -> Result<T, ApiError> {
    let bytes = axum::body::to_bytes(request.into_body(), 16 * 1024)
        .await
        .map_err(|_| {
            ApiError::new(
                StatusCode::BAD_REQUEST,
                "config",
                "corps de requête illisible",
            )
        })?;
    serde_json::from_slice(&bytes)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "config", "JSON invalide"))
}

fn too_many_login_attempts() -> Response {
    ApiError::new(
        StatusCode::TOO_MANY_REQUESTS,
        "auth",
        "trop de tentatives de connexion, réessayez dans quelques minutes",
    )
    .into_response()
}

fn login_rate_limited(state: &ServerState, ip: &str) -> bool {
    crate::state::rate_limited(
        &state.local_login_failures,
        ip,
        LOGIN_MAX_FAILURES,
        LOGIN_WINDOW,
    )
}

fn record_login_failure(state: &ServerState, ip: &str) {
    crate::state::record_failure(&state.local_login_failures, ip, LOGIN_WINDOW);
}
