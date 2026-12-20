//! Authentification du Webmail (Authorization Code + PKCE, session par cookie
//! `HttpOnly` portant un aléa de 32 octets stocké sous forme de condensat),
//! jetons d'appareil (`lvd_…`) et jeton du démon.

pub mod local;
mod oidc;
pub(crate) mod pkce;
pub mod totp;

use std::sync::Arc;

use axum::extract::{ConnectInfo, FromRequestParts, Query, Request, State};
use axum::http::request::Parts;
use axum::http::{header, HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;

use lavande_mail_api::auth::require_token;
use lavande_mail_api::error::ApiError;
use lavande_mail_api::events::StreamTag;

use crate::config::OidcConfig;
use crate::db::now_seconds;
use crate::state::ServerState;

pub use oidc::Oidc;

/// Adresse du client pour les fenêtres glissantes (connexion, appairage).
pub(crate) struct ClientIp(pub(crate) String);

/// Dernière IP valide de `X-Forwarded-For` : derrière un proxy qui ajoute
/// l'adresse de la connexion, les entrées précédentes viennent du client.
fn forwarded_ip(headers: &HeaderMap) -> Option<String> {
    if let Some(raw) = headers
        .get("x-forwarded-for")
        .and_then(|value| value.to_str().ok())
    {
        if let Some(last) = raw
            .split(',')
            .map(str::trim)
            .rfind(|entry| entry.parse::<std::net::IpAddr>().is_ok())
        {
            return Some(last.to_string());
        }
    }
    headers
        .get("x-real-ip")
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|entry| entry.parse::<std::net::IpAddr>().is_ok())
        .map(str::to_string)
}

pub(crate) fn client_ip(headers: &HeaderMap, extensions: &axum::http::Extensions) -> String {
    forwarded_ip(headers)
        .or_else(|| {
            extensions
                .get::<ConnectInfo<std::net::SocketAddr>>()
                .map(|ConnectInfo(addr)| addr.ip().to_string())
        })
        .unwrap_or_else(|| "unknown".to_string())
}

impl FromRequestParts<Arc<ServerState>> for ClientIp {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        _state: &Arc<ServerState>,
    ) -> Result<Self, Self::Rejection> {
        Ok(Self(client_ip(&parts.headers, &parts.extensions)))
    }
}

/// Nom du cookie de session. Le préfixe `lavande_` évite qu'un `session=`
/// d'un autre service du même domaine soit confondu avec celui-ci.
pub const SESSION_COOKIE: &str = "lavande_session";

/// Un mois : le Webmail est un client de consultation quotidien, une
/// reconnexion SSO par semaine n'apporterait rien face au coût pour
/// l'utilisateur, et la révocation reste possible par `/auth/logout`.
const SESSION_TTL: i64 = 30 * 24 * 3600;

/// Préfixe des jetons d'appareil (les distingue du jeton du démon).
pub const DEVICE_TOKEN_PREFIX: &str = "lvd_";

/// Au-delà de ce délai, la dernière activité d'un appareil est réécrite. Une
/// écriture par requête serait du gaspillage : un client qui interroge l'API
/// toutes les deux secondes réécrirait la même colonne des dizaines de milliers
/// de fois par jour.
const DEVICE_TOUCH_INTERVAL: i64 = 60;

/// Qui parle, posé par `require_session_or_token` dans les extensions de la
/// requête : les routes de `crate::devices` y lisent leurs règles d'accès. Un
/// jeton du démon n'est **pas** représenté — son absence vaut démon, ce qui
/// évite d'insérer un contexte qui ne porte rien.
#[derive(Clone, Debug)]
pub(crate) enum AuthContext {
    Session { sub: String, email: String },
    Device { id: String },
}

/// Le temps d'un aller-retour navigateur vers Authentik, large pour un
/// formulaire de mot de passe et deux facteurs, court pour un état volé.
const STATE_TTL: i64 = 600;

/// Construit le client OIDC si l'exploitant l'a configuré. Le `reqwest::Client`
/// est créé ici plutôt qu'à la première requête : un client mal formé doit
/// empêcher le démarrage, pas casser la première connexion.
pub fn open(config: Option<OidcConfig>) -> Result<Option<Oidc>, String> {
    match config {
        Some(config) => {
            let oidc = Oidc::new(config)?;
            if let Some(owner) = oidc.config().owner_sub.as_deref() {
                tracing::info!(owner, "OIDC activé (verrou par sub)");
            } else if let Some(owner) = oidc.config().owner_email.as_deref() {
                tracing::info!(owner, "OIDC activé (verrou par e-mail vérifié)");
            }
            Ok(Some(oidc))
        }
        None => Ok(None),
    }
}

/// Routes montées **hors** du middleware d'authentification : `/auth/login` doit
/// être joignable sans session, c'est le point d'entrée ; `/auth/pairing/redeem`
/// l'est aussi, puisque c'est le code d'appairage à usage unique qui l'autorise
/// (celui qui n'a pas encore de jeton ne peut pas en présenter un). Elles
/// répondent un texte simple, jamais du HTML : elles ne servent qu'au diagnostic
/// d'un flux qui a échoué dans un navigateur.
pub fn router() -> Router<Arc<ServerState>> {
    Router::new()
        .route("/auth/login", get(login))
        .route("/auth/callback", get(callback))
        .route("/auth/logout", post(logout))
        .route("/auth/pairing/redeem", post(crate::devices::redeem))
        .merge(local::public_router())
}

/// Routes de gestion de l'authentification locale (derrière `require_session_or_token`).
pub fn local_api_router() -> Router<Arc<ServerState>> {
    local::api_router()
}

async fn login(State(state): State<Arc<ServerState>>) -> Response {
    let Some(oidc) = state.oidc.as_ref() else {
        return unconfigured();
    };
    let endpoint = match oidc.authorization_endpoint().await {
        Ok(endpoint) => endpoint,
        Err(error) => {
            tracing::error!(error = %error.message(), "découverte OIDC impossible");
            return text(
                error.status(),
                &format!("Découverte OIDC impossible : {}", error.message()),
            );
        }
    };
    let oidc_state = pkce::random_token(32);
    let nonce = pkce::random_token(32);
    let verifier = pkce::random_token(64);
    let challenge = pkce::challenge_s256(&verifier);
    let now = now_seconds();
    match state.db.purge_expired(now) {
        Ok(0) => {}
        Ok(purged) => tracing::debug!(purged, "états et sessions OIDC périmés purgés"),
        // La purge est un entretien : la connexion ne doit pas échouer pour elle.
        Err(error) => tracing::warn!(error = %error, "purge de server.db en échec"),
    }
    if let Err(error) =
        state
            .db
            .insert_oidc_state(&oidc_state, &nonce, &verifier, now, now + STATE_TTL)
    {
        tracing::error!(error = %error, "état OIDC non enregistré");
        return text(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Session OIDC indisponible",
        );
    }
    match authorization_url(
        &endpoint,
        oidc.config(),
        &state.redirect_uri(),
        &oidc_state,
        &nonce,
        &challenge,
    ) {
        Ok(url) => redirect(&url),
        Err(error) => text(StatusCode::BAD_GATEWAY, &error),
    }
}

/// Compose l'URL d'autorisation. `scope` est figé : `profile` n'est là que pour
/// que le jeton d'identité porte un nom d'affichage, les deux autres sont ceux
/// que le verrou et la session exploitent.
fn authorization_url(
    endpoint: &str,
    config: &OidcConfig,
    redirect_uri: &str,
    oidc_state: &str,
    nonce: &str,
    challenge: &str,
) -> Result<String, String> {
    let mut url = url::Url::parse(endpoint)
        .map_err(|error| format!("authorization_endpoint invalide ({endpoint}) : {error}"))?;
    url.query_pairs_mut()
        .append_pair("response_type", "code")
        .append_pair("client_id", &config.client_id)
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("scope", "openid email profile")
        .append_pair("state", oidc_state)
        .append_pair("nonce", nonce)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    Ok(url.into())
}

#[derive(Deserialize)]
struct CallbackQuery {
    code: Option<String>,
    state: Option<String>,
    error: Option<String>,
    error_description: Option<String>,
}

async fn callback(
    State(state): State<Arc<ServerState>>,
    Query(query): Query<CallbackQuery>,
) -> Response {
    let Some(oidc) = state.oidc.as_ref() else {
        return unconfigured();
    };
    let Some(oidc_state) = query.state.as_deref() else {
        return text(
            StatusCode::BAD_REQUEST,
            "État OIDC absent : relancez la connexion depuis /auth/login",
        );
    };
    // Consommé avant toute autre vérification : un `state` ne sert qu'une fois,
    // même si le retour est un refus du fournisseur.
    let pending = match state.db.take_oidc_state(oidc_state, now_seconds()) {
        Ok(Some(pending)) => pending,
        Ok(None) => {
            return text(
                StatusCode::BAD_REQUEST,
                "État OIDC inconnu ou expiré : relancez la connexion depuis /auth/login",
            )
        }
        Err(error) => {
            tracing::error!(error = %error, "état OIDC illisible");
            return text(StatusCode::INTERNAL_SERVER_ERROR, "Session OIDC illisible");
        }
    };
    if let Some(error) = &query.error {
        // L'e-mail et le message viennent du fournisseur, pas de nous : ils
        // partent au journal (diagnostic d'un compte refusé côté Authentik) mais
        // pas à l'écran.
        tracing::warn!(
            error = %error,
            description = query.error_description.as_deref().unwrap_or(""),
            "autorisation OIDC refusée par le fournisseur"
        );
        return text(
            StatusCode::BAD_REQUEST,
            &format!("Autorisation refusée par le fournisseur ({error})"),
        );
    }
    let Some(code) = query.code.as_deref() else {
        return text(
            StatusCode::BAD_REQUEST,
            "Code d'autorisation absent du retour Authentik",
        );
    };
    let identity = match oidc
        .exchange(
            code,
            &state.redirect_uri(),
            &pending.verifier,
            &pending.nonce,
        )
        .await
    {
        Ok(identity) => identity,
        Err(error) => {
            tracing::error!(error = %error.message(), "échange OIDC en échec");
            return text(error.status(), error.message());
        }
    };
    if !oidc.is_owner(&identity) {
        // Le refus est journalisé avec l'identité présentée, jamais avec un
        // jeton : c'est ce qui permet de diagnostiquer un mauvais
        // LAVANDE_OWNER_EMAIL sans rien exposer au navigateur.
        tracing::warn!(
            sub = %identity.sub,
            email = identity.email.as_deref().unwrap_or(""),
            verified = identity.email_verified,
            "identité refusée : ce n'est pas le propriétaire de cette instance"
        );
        return text(
            StatusCode::FORBIDDEN,
            "Identité refusée : ce compte n'est pas le propriétaire de cette instance",
        );
    }
    let token = pkce::random_token(32);
    let now = now_seconds();
    if let Err(error) = state.db.insert_session(
        &pkce::sha256_hex(&token),
        &identity.sub,
        identity.email.as_deref().unwrap_or_default(),
        now,
        now + SESSION_TTL,
    ) {
        tracing::error!(error = %error, "session non enregistrée");
        return text(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Session Webmail non enregistrée",
        );
    }
    tracing::info!(sub = %identity.sub, "session Webmail ouverte");
    let secure = state.public_url.starts_with("https://");
    (
        [(
            header::SET_COOKIE,
            session_cookie(&token, SESSION_TTL, secure),
        )],
        redirect("/"),
    )
        .into_response()
}

async fn logout(State(state): State<Arc<ServerState>>, headers: HeaderMap) -> Response {
    if !pkce::csrf_allows(&axum::http::Method::POST, &headers, &state.public_url) {
        return ApiError::new(
            StatusCode::FORBIDDEN,
            "csrf",
            "déconnexion refusée : origine différente de celle du Webmail",
        )
        .into_response();
    }
    if let Some(token) = cookie(&headers, SESSION_COOKIE) {
        if let Err(error) = state.db.delete_session(&pkce::sha256_hex(&token)) {
            tracing::warn!(error = %error, "session non supprimée en base");
        }
    }
    let secure = state.public_url.starts_with("https://");
    (
        [(header::SET_COOKIE, session_cookie("", 0, secure))],
        redirect("/"),
    )
        .into_response()
}

/// Cookie de session. `Secure` est posé dès que la base publique est HTTPS
/// (déploiement standard derrière Caddy/Nginx/Traefik), tout en autorisant un
/// test local en HTTP sur LAN. `SameSite=Lax` ferme les POST cross-site.
pub(crate) fn session_cookie(token: &str, max_age: i64, secure: bool) -> String {
    if secure {
        format!(
            "{SESSION_COOKIE}={token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age={max_age}"
        )
    } else {
        format!("{SESSION_COOKIE}={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}")
    }
}

/// Jeton présenté en `Authorization: Bearer`. Aucun repli sur la query string :
/// un secret dans une URL finit dans les journaux du mandataire et dans
/// l'historique du navigateur.
fn bearer(headers: &HeaderMap) -> Option<String> {
    let value = headers.get(header::AUTHORIZATION)?.to_str().ok()?;
    let token = value
        .strip_prefix("Bearer ")
        .or_else(|| value.strip_prefix("bearer "))?
        .trim();
    if token.is_empty() {
        None
    } else {
        Some(token.to_string())
    }
}

fn cookie(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(header::COOKIE)?
        .to_str()
        .ok()?
        .split(';')
        .find_map(|pair| {
            let (key, value) = pair.trim().split_once('=')?;
            let value = value.trim();
            if key.trim() == name && !value.is_empty() {
                Some(value.to_string())
            } else {
                None
            }
        })
}

fn unconfigured() -> Response {
    text(
        StatusCode::NOT_FOUND,
        "Authentification OIDC non configurée sur cet hôte (LAVANDE_OIDC_*)",
    )
}

/// `302 Found` explicite (plutôt que `303` de `Redirect::to`).
fn redirect(location: &str) -> Response {
    (
        StatusCode::FOUND,
        [(header::LOCATION, location.to_string())],
    )
        .into_response()
}

fn text(status: StatusCode, message: &str) -> Response {
    (
        status,
        [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
        message.to_string(),
    )
        .into_response()
}

/// Garde de l'API : session du Webmail, jeton d'appareil **ou** jeton du démon.
///
/// `/api/health` est répondue ici même (voir `crate::health`) : `axum` refuse
/// deux handlers pour le même couple chemin/méthode, et la sonde du serveur
/// n'est pas celle de `mail-api`. `/api/oauth/callback` reste exempté comme dans
/// `mail-api` (retour du navigateur, protégé par son propre `state`).
///
/// Le contexte d'authentification et l'étiquette de flux sont posés dans les
/// extensions de la requête : les routes de `crate::devices` y lisent qui parle,
/// et `/api/events` ferme le flux d'un appareil révoqué.
pub async fn require_session_or_token(
    State(state): State<Arc<ServerState>>,
    mut request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    if path == "/api/health" {
        return (StatusCode::OK, Json(crate::health::payload(&state).await)).into_response();
    }
    if path == "/api/oauth/callback" {
        return next.run(request).await;
    }
    if let Some(token) = cookie(request.headers(), SESSION_COOKIE) {
        match state.db.session(&pkce::sha256_hex(&token), now_seconds()) {
            Ok(Some(session)) => {
                if !pkce::csrf_allows(request.method(), request.headers(), &state.public_url) {
                    return ApiError::new(
                        StatusCode::FORBIDDEN,
                        "csrf",
                        "requête refusée : écriture d'une origine autre que celle du Webmail",
                    )
                    .into_response();
                }
                tracing::debug!(sub = %session.sub, email = %session.email, "requête Webmail");
                request.extensions_mut().insert(AuthContext::Session {
                    sub: session.sub,
                    email: session.email,
                });
                return next.run(request).await;
            }
            // Cookie inconnu, expiré ou forgé : ce n'est pas une erreur, le
            // client peut simplement être une application avec son jeton.
            Ok(None) => {}
            Err(error) => {
                return ApiError::internal("auth", format!("session illisible : {error}"))
                    .into_response()
            }
        }
    }
    if let Some(token) = bearer(request.headers()) {
        if token.starts_with(DEVICE_TOKEN_PREFIX) {
            return device_request(&state, request, next, &token).await;
        }
    }
    // Aucune logique de jeton n'est recopiée ici : `require_token` porte déjà le
    // Bearer et l'exception `?token=` de `/api/events` (SSE sans en-tête).
    match require_token(State(Arc::clone(&state.mail)), request, next).await {
        Ok(response) => response,
        Err(error) => error.into_response(),
    }
}

/// Jeton d'appareil `lvd_…` : opaque, cherché par son condensat, et refusé dès
/// qu'il est révoqué. Un appareil révoqué n'obtient rien de plus qu'un jeton
/// inconnu — le message ne dit jamais lequel des deux c'est.
async fn device_request(
    state: &Arc<ServerState>,
    mut request: Request,
    next: Next,
    token: &str,
) -> Response {
    let device = match state.db.device_by_token_hash(&pkce::sha256_hex(token)) {
        Ok(Some(device)) => device,
        Ok(None) => {
            return ApiError::new(
                StatusCode::UNAUTHORIZED,
                "auth",
                "jeton d'appareil révoqué ou inconnu",
            )
            .into_response()
        }
        Err(error) => {
            return ApiError::internal("auth", format!("appareil illisible : {error}"))
                .into_response()
        }
    };
    let now = now_seconds();
    if now - device.last_seen_at > DEVICE_TOUCH_INTERVAL {
        if let Err(error) = state.db.touch_device_last_seen(&device.id, now) {
            // L'activité est une statistique : son écriture ne peut pas fermer
            // l'API à un client par ailleurs authentifié.
            tracing::warn!(error = %error, device = %device.id, "dernière activité non enregistrée");
        }
    }
    tracing::debug!(device = %device.id, "requête d'appareil");
    // L'étiquette du flux SSE **est** l'identifiant de l'appareil : révoquer
    // l'appareil ferme donc ses flux actifs sans avoir à les retrouver.
    request
        .extensions_mut()
        .insert(StreamTag(device.id.clone()));
    request
        .extensions_mut()
        .insert(AuthContext::Device { id: device.id });
    next.run(request).await
}
