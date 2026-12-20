//! OAuth2 « application installée » : consentement dans le navigateur, retour
//! sur la boucle locale du démon, jeton conservé côté service. Le navigateur ne
//! voit jamais de jeton : il est redirigé, puis suit l'état de la session.

use std::collections::HashMap;
use std::env;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use lavande_mail::config::{AccountConfig, AuthConfig, Endpoint};
use lavande_mail::imap;
use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use url::Url;

use crate::config_file::StoredAuth;
use crate::error::ApiError;
use crate::secrets::AccountSecrets;
use crate::state::AppState;

const SESSION_TTL: Duration = Duration::from_secs(600);
/// Budget de réessais de l'échange sur une panne réseau (le front interroge le
/// statut toutes les 1,5 s, soit une trentaine de secondes au total).
const MAX_TRANSPORT_ATTEMPTS: u32 = 20;
const GOOGLE_AUTH: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN: &str = "https://oauth2.googleapis.com/token";
const GOOGLE_SCOPE: &str =
    "https://mail.google.com/ https://www.googleapis.com/auth/calendar openid email";
const GOOGLE_MAIL_SCOPE: &str = "https://mail.google.com/";
const MICROSOFT_AUTH: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const MICROSOFT_TOKEN: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const MICROSOFT_SCOPE: &str =
    "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send offline_access openid email";
/// Point de demande du code d'appareil : aucune redirect URI n'y intervient,
/// donc un même identifiant d'application sert à tous les serveurs.
const MICROSOFT_DEVICE: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/devicecode";
/// Type de subvention du flux appareil (RFC 8628).
const DEVICE_CODE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
/// Ralentissement imposé par la RFC 8628 sur `slow_down`.
const SLOW_DOWN_STEP: u64 = 5;

#[derive(Deserialize)]
pub struct StartRequest {
    pub provider: String,
    pub email: String,
    pub label: String,
    pub id: Option<String>,
    pub imap: Endpoint,
    pub smtp: Endpoint,
    #[serde(default)]
    pub client_id: Option<String>,
    #[serde(default)]
    pub client_secret: Option<String>,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub token_endpoint: Option<String>,
    #[serde(default)]
    pub auth_endpoint: Option<String>,
    /// Point `devicecode`, laissé au défaut Microsoft hors auto-hébergement.
    #[serde(default)]
    pub device_endpoint: Option<String>,
}

#[derive(Serialize)]
pub struct StartResponse {
    pub session: String,
    pub auth_url: String,
    pub redirect_uri: String,
}

/// Flux appareil : le code à recopier dans le navigateur, et de quoi cadencer
/// les interrogations de `/api/oauth/device/poll`.
#[derive(Serialize)]
pub struct DeviceStartResponse {
    pub session: String,
    pub user_code: String,
    pub verification_uri: String,
    pub expires_in: u64,
    pub interval: u64,
}

#[derive(Serialize)]
pub struct StatusResponse {
    pub status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Deserialize)]
pub struct CallbackQuery {
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Deserialize)]
pub struct StatusQuery {
    pub session: String,
}

#[derive(Clone)]
struct Provider {
    auth_endpoint: String,
    token_endpoint: String,
    scope: String,
    client_id: String,
    client_secret: Option<String>,
}

struct Exchange {
    refresh_token: String,
    access_token: Option<String>,
    id_token: Option<String>,
}

enum Outcome {
    Pending,
    CodeReceived {
        code: String,
        redirect_uri: String,
    },
    /// Flux appareil : l'utilisateur n'a pas encore saisi le code, `next_poll`
    /// borne la cadence d'interrogation du fournisseur.
    DevicePending {
        device_code: String,
        interval: u64,
        next_poll: Instant,
    },
    Finishing,
    Done(String),
    Failed(String),
}

pub struct Session {
    state: String,
    verifier: String,
    provider: Provider,
    config: AccountConfig,
    /// Échéance de la session : `SESSION_TTL` en flux code, ou `expires_in`
    /// négocié par le fournisseur en flux appareil (souvent 900 s chez Microsoft).
    expires_at: Instant,
    attempts: u32,
    outcome: Outcome,
    /// `true` quand la session réautorise un compte existant : l'échange
    /// remplace alors ses secrets au lieu de créer le compte.
    reauth: bool,
}

/// Session dont le store peut purger l'entrée une fois l'échéance passée.
pub trait Expiring {
    fn expires_at(&self) -> Instant;
}

impl Expiring for Session {
    fn expires_at(&self) -> Instant {
        self.expires_at
    }
}

/// Sessions en attente d'un retour du fournisseur, chacune avec son échéance
/// propre : le flux code vit `SESSION_TTL`, les flux appareil suivent
/// l'`expires_in` négocié. Partagé par OAuth2 et GitHub Copilot.
pub struct SessionStore<T> {
    inner: Mutex<HashMap<String, T>>,
}

impl<T> Default for SessionStore<T> {
    fn default() -> Self {
        Self {
            inner: Mutex::new(HashMap::new()),
        }
    }
}

impl<T: Expiring> SessionStore<T> {
    pub fn insert(&self, session: T) -> String {
        let id = token(24);
        let now = Instant::now();
        let mut sessions = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        sessions.retain(|_, entry| now < entry.expires_at());
        sessions.insert(id.clone(), session);
        id
    }

    pub fn with<F, R>(&self, id: &str, apply: F) -> Option<R>
    where
        F: FnOnce(&mut T) -> Option<R>,
    {
        let now = Instant::now();
        let mut sessions = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        sessions.retain(|_, entry| now < entry.expires_at());
        sessions.get_mut(id).and_then(apply)
    }

    /// Comme `with`, en désignant la session par un prédicat (le `state` OAuth
    /// rendu au navigateur).
    pub fn with_matching<F, R>(&self, predicate: impl Fn(&T) -> bool, apply: F) -> Option<R>
    where
        F: FnOnce(&mut T) -> Option<R>,
    {
        let now = Instant::now();
        let mut sessions = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        sessions.retain(|_, entry| now < entry.expires_at());
        sessions
            .values_mut()
            .find(|entry| predicate(entry))
            .and_then(apply)
    }
}

pub type Sessions = SessionStore<Session>;

fn status_of(session: &Session) -> StatusResponse {
    let (status, account_id, error) = match &session.outcome {
        Outcome::Pending => ("pending", None, None),
        Outcome::CodeReceived { .. } => ("code_received", None, None),
        Outcome::DevicePending { .. } => ("pending", None, None),
        Outcome::Finishing => ("pending", None, None),
        Outcome::Done(account) => ("done", Some(account.clone()), None),
        Outcome::Failed(error) => ("failed", None, Some(error.clone())),
    };
    StatusResponse {
        status,
        account_id,
        error,
    }
}

pub async fn start(state: &AppState, request: StartRequest) -> Result<StartResponse, ApiError> {
    let saved = load_saved_provider_credentials(state, &request.provider).await?;
    let provider = provider_of(&request, state.public_url(), saved)?;
    let config = account_config(&request, &provider);
    let response = begin(state, provider, config, false)?;
    tracing::info!(session = %response.session, "consentement OAuth2 demandé");
    Ok(response)
}

/// Flux appareil : le fournisseur rend un code court que l'utilisateur saisit
/// dans le navigateur ; le serveur interroge ensuite le point de jeton, sans
/// redirect URI ni retour sur la boucle locale — le client ID partagé suffit,
/// y compris derrière un serveur distant.
pub async fn device_start(
    state: &AppState,
    request: StartRequest,
) -> Result<DeviceStartResponse, ApiError> {
    if !request.provider.eq_ignore_ascii_case("microsoft") {
        return Err(ApiError::bad_request(
            "config",
            "le flux appareil n'est disponible que pour Microsoft",
        ));
    }
    let saved = load_saved_provider_credentials(state, &request.provider).await?;
    let provider = provider_of(&request, state.public_url(), saved)?;
    let config = account_config(&request, &provider);
    let device = request_device_code(
        &provider,
        device_endpoint_url(request.device_endpoint.as_deref()),
    )
    .await?;
    let session = device_session(provider, config, &device, false);
    let id = state.sessions().insert(session);
    tracing::info!(session = %id, "code d'appareil OAuth2 demandé");
    Ok(DeviceStartResponse {
        session: id,
        user_code: device.user_code,
        verification_uri: device.verification_uri,
        expires_in: device.expires_in,
        interval: device.interval,
    })
}

/// Interroge le point de jeton pour une session en attente de code. Avant
/// `next_poll`, aucun appel ne part : le front peut interroger au rythme qu'il
/// veut, le fournisseur ne voit que la cadence négociée.
pub async fn device_poll(state: &AppState, session: &str) -> Result<StatusResponse, ApiError> {
    let Some(waiting) = state.sessions().with(session, |entry| {
        let (device_code, interval) = match &entry.outcome {
            Outcome::DevicePending {
                device_code,
                interval,
                next_poll,
            } if Instant::now() >= *next_poll => (device_code.clone(), *interval),
            _ => return None,
        };
        entry.outcome = Outcome::Finishing;
        Some(DeviceWaiting {
            device_code,
            interval,
            attempts: entry.attempts,
            provider: entry.provider.clone(),
            config: entry.config.clone(),
            reauth: entry.reauth,
        })
    }) else {
        return status(state, session);
    };

    let DeviceWaiting {
        device_code,
        interval,
        attempts,
        provider,
        config,
        reauth,
    } = waiting;
    let (outcome, attempts) = match poll_device_code(&provider, &device_code).await {
        Ok(DevicePollReply::Granted(exchange)) => {
            match finish_with_exchange(state, provider, config, exchange, reauth).await {
                Ok(account_id) => {
                    tracing::info!(account = %account_id, "compte OAuth2 connecté");
                    (Outcome::Done(account_id), attempts)
                }
                Err(error) => {
                    tracing::warn!(error = %error.message(), "connexion OAuth2 refusée");
                    (Outcome::Failed(error.message().to_string()), attempts)
                }
            }
        }
        Ok(DevicePollReply::Pending) => (device_pending(&device_code, interval), attempts),
        Ok(DevicePollReply::SlowDown) => (
            device_pending(&device_code, interval + SLOW_DOWN_STEP),
            attempts,
        ),
        Ok(DevicePollReply::Refused(message)) => {
            tracing::warn!(error = %message, "flux appareil refusé");
            (Outcome::Failed(message), attempts)
        }
        Err(error) if attempts < MAX_TRANSPORT_ATTEMPTS => {
            tracing::warn!(
                error = %error.message(),
                attempt = attempts + 1,
                "flux appareil interrompu : nouvelle tentative au prochain appel"
            );
            // On autorise un réessai immédiat sans écraser l'intervalle négocié :
            // dès que le fournisseur répond `Pending`, la cadence initiale reprend.
            (
                Outcome::DevicePending {
                    device_code,
                    interval,
                    next_poll: Instant::now(),
                },
                attempts + 1,
            )
        }
        Err(error) => (Outcome::Failed(error.message().to_string()), attempts),
    };
    state.sessions().with(session, |entry| {
        entry.outcome = outcome;
        entry.attempts = attempts;
        Some(())
    });
    status(state, session)
}

/// Session appareil dont l'échéance d'interrogation est atteinte : tout ce qu'il
/// faut pour parler au fournisseur et finir la connexion hors du verrou.
struct DeviceWaiting {
    device_code: String,
    interval: u64,
    attempts: u32,
    provider: Provider,
    config: AccountConfig,
    reauth: bool,
}

/// Réponse du point `devicecode` : le code à recopier dans le navigateur et la
/// cadence d'interrogation imposée, en secondes.
struct DeviceCode {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    interval: u64,
}

async fn request_device_code(provider: &Provider, endpoint: &str) -> Result<DeviceCode, ApiError> {
    let response = http_client()?
        .post(endpoint)
        .form(&[
            ("client_id", provider.client_id.as_str()),
            ("scope", provider.scope.as_str()),
        ])
        .send()
        .await
        .map_err(|error| {
            ApiError::transport(
                "oauth",
                format!("demande du code d'appareil impossible : {error}"),
            )
        })?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(ApiError::gateway(
            "oauth",
            refusal_message(status.as_u16(), &body),
        ));
    }
    let payload: serde_json::Value = serde_json::from_str(&body).map_err(|error| {
        ApiError::gateway(
            "oauth",
            format!("réponse du fournisseur illisible : {error}"),
        )
    })?;
    let required = |name: &str| {
        text_field(&payload, name)
            .ok_or_else(|| ApiError::gateway("oauth", format!("réponse sans « {name} »")))
    };
    let number = |name: &str| {
        payload
            .get(name)
            .and_then(serde_json::Value::as_u64)
            .ok_or_else(|| ApiError::gateway("oauth", format!("réponse sans « {name} »")))
    };
    Ok(DeviceCode {
        device_code: required("device_code")?,
        user_code: required("user_code")?,
        verification_uri: required("verification_uri")?,
        expires_in: number("expires_in")?,
        interval: number("interval")?,
    })
}

enum DevicePollReply {
    Granted(Exchange),
    /// Code pas encore saisi : rien à faire, on réessaiera.
    Pending,
    /// Trop d'interrogations : le fournisseur impose d'espacer.
    SlowDown,
    /// Refus définitif (code expiré, consentement refusé, autre erreur).
    Refused(String),
}

async fn poll_device_code(
    provider: &Provider,
    device_code: &str,
) -> Result<DevicePollReply, ApiError> {
    let response = http_client()?
        .post(&provider.token_endpoint)
        .form(&[
            ("grant_type", DEVICE_CODE_GRANT),
            ("device_code", device_code),
            ("client_id", provider.client_id.as_str()),
        ])
        .send()
        .await
        .map_err(|error| {
            ApiError::transport(
                "oauth",
                format!("interrogation du code d'appareil impossible : {error}"),
            )
        })?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    Ok(device_reply(status.as_u16(), &body))
}

/// Verdict d'une réponse du point de jeton pendant le flux appareil : la RFC
/// 8628 y met le motif de refus dans `error`, avec le statut 400.
fn device_reply(code: u16, body: &str) -> DevicePollReply {
    let payload: serde_json::Value = match serde_json::from_str(body) {
        Ok(payload) => payload,
        Err(error) => {
            return DevicePollReply::Refused(format!(
                "réponse du fournisseur illisible ({code}) : {error}"
            ))
        }
    };
    if (200..300).contains(&code) {
        let Some(refresh_token) = text_field(&payload, "refresh_token") else {
            return DevicePollReply::Refused(
                "aucun refresh token : l'accès hors ligne n'a pas été accordé".to_string(),
            );
        };
        return DevicePollReply::Granted(Exchange {
            refresh_token,
            access_token: text_field(&payload, "access_token"),
            id_token: text_field(&payload, "id_token"),
        });
    }
    match payload.get("error").and_then(serde_json::Value::as_str) {
        Some("authorization_pending") => DevicePollReply::Pending,
        Some("slow_down") => DevicePollReply::SlowDown,
        Some("expired_token") => DevicePollReply::Refused(
            "le code a expiré avant sa saisie ; relance la connexion pour en obtenir un autre"
                .to_string(),
        ),
        Some("authorization_declined") => DevicePollReply::Refused(
            "la connexion a été refusée dans le navigateur ; relance la connexion pour réessayer"
                .to_string(),
        ),
        Some(reason) => DevicePollReply::Refused(format!(
            "le fournisseur a refusé la connexion ({code}) : {reason}"
        )),
        None => DevicePollReply::Refused(format!("le fournisseur a refusé la connexion ({code})")),
    }
}

/// Session remise en attente de code, `interval` secondes plus tard.
fn device_pending(device_code: &str, interval: u64) -> Outcome {
    Outcome::DevicePending {
        device_code: device_code.to_string(),
        interval,
        next_poll: Instant::now() + Duration::from_secs(interval),
    }
}

/// Configuration du compte visé : le fournisseur fixe les points
/// d'authentification, le refresh token reste vide jusqu'à l'échange.
fn account_config(request: &StartRequest, provider: &Provider) -> AccountConfig {
    AccountConfig {
        id: request.id.clone().unwrap_or_else(|| slug(&request.email)),
        label: request.label.clone(),
        email: request.email.clone(),
        username: request.email.clone(),
        imap: request.imap.clone(),
        smtp: request.smtp.clone(),
        auth: AuthConfig::OAuth2 {
            client_id: provider.client_id.clone(),
            client_secret: provider.client_secret.clone().unwrap_or_default(),
            refresh_token: String::new(),
            token_endpoint: provider.token_endpoint.clone(),
        },
        synced_folders: None,
        ai_folders: None,
    }
}

/// Charge la configuration OAuth2 existante d'un compte pour une réautorisation.
async fn load_stored_oauth(
    state: &AppState,
    account_id: &str,
) -> Result<(Provider, AccountConfig), ApiError> {
    // Un identifiant inconnu est une faute de la demande, pas du stockage : le
    // front distingue les deux par `kind`.
    let stored = state
        .stored_accounts()?
        .into_iter()
        .find(|account| account.id == account_id)
        .ok_or_else(|| {
            ApiError::new(
                axum::http::StatusCode::NOT_FOUND,
                "config",
                format!("compte « {account_id} » inconnu"),
            )
        })?;
    let StoredAuth::OAuth2 {
        client_id,
        token_endpoint,
        ..
    } = stored.auth
    else {
        return Err(ApiError::bad_request(
            "config",
            format!(
                "le compte « {account_id} » n'utilise pas OAuth2 : sa reconnexion se fait en \
                 saisissant son mot de passe"
            ),
        ));
    };
    let client_secret = match state.secrets().get(account_id).await? {
        Some(AccountSecrets::OAuth2 { client_secret, .. }) => Some(client_secret),
        _ => None,
    };
    let (client_id, client_secret) = if token_endpoint
        .to_ascii_lowercase()
        .contains("googleapis.com")
        && !is_loopback_url(state.public_url())
    {
        match env_provider_credentials("google") {
            (Some(env_id), env_secret) => (env_id, env_secret),
            (None, _) => (client_id, client_secret),
        }
    } else {
        (client_id, client_secret)
    };
    let provider = stored_provider(&client_id, &token_endpoint, client_secret)?;
    let config = AccountConfig {
        id: stored.id,
        label: stored.label,
        email: stored.email,
        username: stored.username,
        imap: stored.imap,
        smtp: stored.smtp,
        auth: AuthConfig::OAuth2 {
            client_id: provider.client_id.clone(),
            client_secret: provider.client_secret.clone().unwrap_or_default(),
            refresh_token: String::new(),
            token_endpoint: provider.token_endpoint.clone(),
        },
        synced_folders: stored.synced_folders,
        ai_folders: stored.ai_folders,
    };
    Ok((provider, config))
}

/// Réautorise un compte déjà présent : le fournisseur est déduit du point de
/// jeton enregistré, les serveurs et l'identité sont repris tels quels, et rien
/// du compte n'est recréé — seul le refresh token du coffre changera.
pub async fn start_reconnect(
    state: &AppState,
    account_id: &str,
) -> Result<StartResponse, ApiError> {
    let (provider, config) = load_stored_oauth(state, account_id).await?;
    let response = begin(state, provider, config, true)?;
    tracing::info!(session = %response.session, account = %account_id, "reconnexion OAuth2 demandée");
    Ok(response)
}

/// Réautorise un compte Microsoft par flux appareil : indispensable pour les
/// comptes ouverts via le client public Thunderbird (aucune redirect URI web).
pub async fn device_reconnect(
    state: &AppState,
    account_id: &str,
    device_endpoint: Option<&str>,
) -> Result<DeviceStartResponse, ApiError> {
    let (provider, config) = load_stored_oauth(state, account_id).await?;
    let endpoint = device_endpoint_url(device_endpoint);
    let endpoint_lower = provider.token_endpoint.to_ascii_lowercase();
    if endpoint == MICROSOFT_DEVICE
        && !endpoint_lower.contains("microsoftonline.com")
        && !endpoint_lower.contains("live.com")
    {
        return Err(ApiError::bad_request(
            "config",
            "la reconnexion par flux appareil n'est disponible que pour Microsoft",
        ));
    }
    let device = request_device_code(&provider, endpoint).await?;
    let session = device_session(provider, config, &device, true);
    let id = state.sessions().insert(session);
    tracing::info!(session = %id, account = %account_id, "reconnexion OAuth2 par code d'appareil demandée");
    Ok(DeviceStartResponse {
        session: id,
        user_code: device.user_code,
        verification_uri: device.verification_uri,
        expires_in: device.expires_in,
        interval: device.interval,
    })
}

/// Point `devicecode` réellement appelé : la surcharge n'est acceptée que sur
/// la boucle locale (fournisseur factice des tests), jamais vers un hôte
/// arbitraire choisi par l'appelant — sinon le point Microsoft.
fn device_endpoint_url(requested: Option<&str>) -> &str {
    requested
        .filter(|url| is_loopback_url(url))
        .unwrap_or(MICROSOFT_DEVICE)
}

/// Session d'un flux appareil : même gabarit pour un nouveau compte et une
/// reconnexion, seules la configuration et le marqueur changent.
fn device_session(
    provider: Provider,
    config: AccountConfig,
    device: &DeviceCode,
    reauth: bool,
) -> Session {
    Session {
        // Aucun retour navigateur ne rejouera ce `state` : il ne sert qu'à
        // rendre la session unique.
        state: token(24),
        verifier: String::new(),
        provider,
        config,
        expires_at: Instant::now()
            + Duration::from_secs(device.expires_in.max(SESSION_TTL.as_secs())),
        attempts: 0,
        outcome: Outcome::DevicePending {
            device_code: device.device_code.clone(),
            interval: device.interval,
            next_poll: Instant::now(),
        },
        reauth,
    }
}

/// Ouvre une session de consentement (PKCE + `state`) pour une configuration
/// déjà construite : les deux entrées — nouveau compte et reconnexion — ne
/// diffèrent que par cette configuration et le marqueur de reconnexion.
fn begin(
    state: &AppState,
    provider: Provider,
    config: AccountConfig,
    reauth: bool,
) -> Result<StartResponse, ApiError> {
    let redirect_uri = format!("{}/api/oauth/callback", state.public_url());
    let verifier = token(32);
    let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
    let oauth_state = token(24);
    let auth_url = authorize_url(&provider, &redirect_uri, &oauth_state, &challenge)?;
    let session = Session {
        state: oauth_state,
        verifier,
        provider,
        config,
        expires_at: Instant::now() + SESSION_TTL,
        attempts: 0,
        outcome: Outcome::Pending,
        reauth,
    };
    let id = state.sessions().insert(session);
    Ok(StartResponse {
        session: id,
        auth_url,
        redirect_uri,
    })
}

/// Le fournisseur derrière un point de jeton enregistré. Un fournisseur
/// « custom » reste hors d'atteinte : son URL de consentement et son périmètre
/// n'ont jamais été gardés, il n'y a rien à rejouer.
fn stored_provider(
    client_id: &str,
    token_endpoint: &str,
    client_secret: Option<String>,
) -> Result<Provider, ApiError> {
    if client_id.trim().is_empty() {
        return Err(ApiError::bad_request(
            "config",
            "reconnexion automatique non disponible : aucun identifiant d'application \
             enregistré pour ce compte ; retire le compte puis reconnecte-le",
        ));
    }
    let endpoint = token_endpoint.to_ascii_lowercase();
    let (auth_endpoint, scope) = if endpoint.contains("googleapis.com") {
        (GOOGLE_AUTH, GOOGLE_SCOPE)
    } else if endpoint.contains("microsoftonline.com") {
        (MICROSOFT_AUTH, MICROSOFT_SCOPE)
    } else {
        return Err(ApiError::bad_request(
            "config",
            "reconnexion automatique non disponible pour ce fournisseur ; retire le compte \
             puis reconnecte-le",
        ));
    };
    Ok(Provider {
        auth_endpoint: auth_endpoint.to_string(),
        token_endpoint: token_endpoint.to_string(),
        scope: scope.to_string(),
        client_id: client_id.to_string(),
        // Un secret vide n'est jamais envoyé au fournisseur : les points de jeton
        // refusent la clé présente mais vide, comme sur le chemin de création.
        client_secret: client_secret.filter(|secret| !secret.trim().is_empty()),
    })
}

/// Le navigateur arrive ici après consentement : seule la réception du code a
/// lieu, sans aucun appel réseau (l'application peut être en arrière-plan).
pub async fn callback(state: &AppState, query: CallbackQuery) -> (axum::http::StatusCode, String) {
    let Some(code) = query.code.clone() else {
        if let Some(reason) = &query.error {
            mark_by_state(state, query.state.as_deref(), Err(reason.clone()));
        }
        return (
            axum::http::StatusCode::OK,
            page("Connexion refusée", "Le consentement a été refusé.", false),
        );
    };
    let Some(oauth_state) = query.state.clone() else {
        return (
            axum::http::StatusCode::BAD_REQUEST,
            page("Connexion impossible", "Paramètre state manquant.", false),
        );
    };

    let redirect_uri = format!("{}/api/oauth/callback", state.public_url());
    let found = state.sessions().with_matching(
        |session| session.state == oauth_state,
        |session| {
            if !matches!(session.outcome, Outcome::Pending) {
                return None;
            }
            session.outcome = Outcome::CodeReceived {
                code: code.clone(),
                redirect_uri: redirect_uri.clone(),
            };
            Some(())
        },
    );
    if found.is_none() {
        return (
            axum::http::StatusCode::UNAUTHORIZED,
            page(
                "Connexion impossible",
                "Cette demande a expiré ou a déjà servi.",
                false,
            ),
        );
    }

    tracing::info!("code de consentement OAuth2 reçu");
    (
        axum::http::StatusCode::OK,
        page(
            "Consentement enregistré",
            "Revenez à Lavande : la connexion se termine automatiquement.",
            true,
        ),
    )
}

/// Échange le code reçu, appelé au retour de l'application au premier plan.
pub async fn complete(state: &AppState, session: &str) -> Result<StatusResponse, ApiError> {
    let received = state.sessions().with(session, |entry| {
        let (code, redirect_uri) = match &entry.outcome {
            Outcome::CodeReceived { code, redirect_uri } => (code.clone(), redirect_uri.clone()),
            _ => return None,
        };
        let provider = entry.provider.clone();
        let verifier = entry.verifier.clone();
        let config = entry.config.clone();
        let reauth = entry.reauth;
        entry.outcome = Outcome::Finishing;
        Some((provider, verifier, config, code, redirect_uri, reauth))
    });
    let Some((provider, verifier, config, code, redirect_uri, reauth)) = received else {
        return status(state, session);
    };

    let outcome = finish(
        state,
        provider,
        verifier,
        config,
        code.clone(),
        redirect_uri.clone(),
        reauth,
    )
    .await;
    state.sessions().with(session, |entry| {
        entry.outcome = match outcome {
            Ok(account_id) => {
                tracing::info!(account = %account_id, "compte OAuth2 connecté");
                Outcome::Done(account_id)
            }
            Err(error) if error.is_transient() && entry.attempts < MAX_TRANSPORT_ATTEMPTS => {
                entry.attempts += 1;
                tracing::warn!(
                    error = %error.message(),
                    attempt = entry.attempts,
                    "échange OAuth2 interrompu : nouvelle tentative au prochain appel"
                );
                Outcome::CodeReceived { code, redirect_uri }
            }
            Err(error) => {
                let message = error.message().to_string();
                tracing::warn!(error = %message, "connexion OAuth2 refusée");
                Outcome::Failed(message)
            }
        };
        Some(())
    });
    status(state, session)
}

pub fn status(state: &AppState, session: &str) -> Result<StatusResponse, ApiError> {
    state
        .sessions()
        .with(session, |entry| Some(status_of(entry)))
        .ok_or_else(|| ApiError::not_found("session OAuth2 inconnue ou expirée"))
}

async fn finish(
    state: &AppState,
    provider: Provider,
    verifier: String,
    config: AccountConfig,
    code: String,
    redirect_uri: String,
    reauth: bool,
) -> Result<String, ApiError> {
    let exchange = exchange(&provider, &verifier, &code, &redirect_uri).await?;
    finish_with_exchange(state, provider, config, exchange, reauth).await
}

/// Suite identique pour les deux flux — code rendu au navigateur et code
/// d'appareil — une fois le refresh token obtenu : identité vérifiée, secrets
/// fixés, puis création du compte ou remplacement des jetons d'une reconnexion.
async fn finish_with_exchange(
    state: &AppState,
    provider: Provider,
    mut config: AccountConfig,
    exchange: Exchange,
    reauth: bool,
) -> Result<String, ApiError> {
    verify_identity(&exchange, &provider.token_endpoint, &config.email).await?;
    config.auth = AuthConfig::OAuth2 {
        client_id: provider.client_id,
        client_secret: provider.client_secret.unwrap_or_default(),
        refresh_token: exchange.refresh_token,
        token_endpoint: provider.token_endpoint,
    };
    config.validate()?;

    // Une reconnexion vise un compte qui existe déjà : le doublon est l'objet
    // même de la demande, seuls les secrets changent.
    if !reauth
        && state
            .stored_accounts()?
            .iter()
            .any(|known| known.id == config.id)
    {
        return Err(ApiError::conflict(
            "config",
            format!(
                "le compte « {} » est déjà connecté sur cet appareil ; retire-le dans \
                 Réglages → Comptes avant de le reconfigurer",
                config.id
            ),
        ));
    }
    let mut session = imap::connect_with(&config, state.tls()).await?;
    if reauth {
        if state
            .store()
            .list_folders(&config.id)
            .map(|folders| folders.is_empty())
            .unwrap_or(true)
        {
            if let Ok(folders) = imap::list_folders(&mut session, &config.id).await {
                let _ = state
                    .store()
                    .upsert_account(&config.id, &config.label, &config.email);
                for folder in &folders {
                    let _ = state.store().upsert_folder(folder);
                }
            }
        }
        let _ = session.logout().await;
        state.complete_reauth(&config).await?;
        crate::events::unwatch(state, &config.id);
        state
            .events()
            .publish(crate::events::Event::accounts_updated(&config.id));
        return Ok(config.id);
    }
    let folders = imap::list_folders(&mut session, &config.id).await?;
    let _ = session.logout().await;
    state.add_account(&config, &folders).await?;
    Ok(config.id)
}

async fn verify_identity(
    exchange: &Exchange,
    token_endpoint: &str,
    expected: &str,
) -> Result<(), ApiError> {
    if let Some(authorized) = exchange.id_token.as_deref().and_then(jwt_email) {
        if !authorized.eq_ignore_ascii_case(expected) {
            return Err(ApiError::gateway(
                "oauth",
                format!(
                    "Le compte autorisé ({authorized}) ne correspond pas à l'adresse saisie \
                     ({expected}). Sur l'écran de consentement, choisis le compte attendu dans \
                     le navigateur."
                ),
            ));
        }
    }
    let Some(url) = tokeninfo_url(token_endpoint) else {
        return Ok(());
    };
    let Some(access_token) = exchange.access_token.as_deref() else {
        return Ok(());
    };
    if gmail_granted(&url, access_token).await == Some(false) {
        return Err(ApiError::gateway(
            "oauth",
            "La permission Gmail n'a pas été accordée : sur l'écran de consentement, coche \
             l'accès à Gmail.",
        ));
    }
    Ok(())
}

fn jwt_email(id_token: &str) -> Option<String> {
    let encoded = id_token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(encoded.trim_end_matches('=')).ok()?;
    let claims: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    // Entra ID / Exchange Online renvoie parfois `preferred_username` ou `upn`
    // sans claim `email`.
    for key in ["email", "preferred_username", "upn"] {
        if let Some(value) = claims.get(key).and_then(|v| v.as_str()) {
            let trimmed = value.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

/// `https://oauth2.googleapis.com/tokeninfo` pour le point de jeton de Google.
fn tokeninfo_url(token_endpoint: &str) -> Option<String> {
    let base = token_endpoint.strip_suffix("/token")?;
    base.contains("googleapis.com")
        .then(|| format!("{base}/tokeninfo"))
}

/// Best-effort : `None` quand tokeninfo ne répond pas, la garde ne bloque pas.
async fn gmail_granted(url: &str, access_token: &str) -> Option<bool> {
    let response = http_client()
        .ok()?
        .get(url)
        .query(&[("access_token", access_token)])
        .send()
        .await
        .ok()?;
    let body = response.text().await.ok()?;
    let payload: serde_json::Value = serde_json::from_str(&body).ok()?;
    let scope = payload.get("scope")?.as_str()?;
    Some(
        scope
            .split_whitespace()
            .any(|granted| granted == GOOGLE_MAIL_SCOPE),
    )
}

fn http_client() -> Result<reqwest::Client, ApiError> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|error| ApiError::internal("oauth", format!("client HTTP : {error}")))
}

async fn exchange(
    provider: &Provider,
    verifier: &str,
    code: &str,
    redirect_uri: &str,
) -> Result<Exchange, ApiError> {
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("code", code),
        ("redirect_uri", redirect_uri),
        ("client_id", provider.client_id.as_str()),
        ("code_verifier", verifier),
    ];
    if let Some(secret) = &provider.client_secret {
        form.push(("client_secret", secret.as_str()));
    }
    let client = http_client()?;
    let response = client
        .post(&provider.token_endpoint)
        .form(&form)
        .send()
        .await
        .map_err(|error| {
            let mut message = format!("{error}");
            let mut cause = std::error::Error::source(&error);
            while let Some(source) = cause {
                message.push_str(&format!(" → {source}"));
                cause = source.source();
            }
            ApiError::transport("oauth", format!("échange du code impossible : {message}"))
        })?;
    let status = response.status();
    let body = response.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(ApiError::gateway(
            "oauth",
            refusal_message(status.as_u16(), &body),
        ));
    }
    let payload: serde_json::Value = serde_json::from_str(&body).map_err(|error| {
        ApiError::gateway(
            "oauth",
            format!("réponse du fournisseur illisible : {error}"),
        )
    })?;
    let refresh_token = text_field(&payload, "refresh_token").ok_or_else(|| {
        ApiError::gateway(
            "oauth",
            "aucun refresh token : l'accès hors ligne n'a pas été accordé",
        )
    })?;
    Ok(Exchange {
        refresh_token,
        access_token: text_field(&payload, "access_token"),
        id_token: text_field(&payload, "id_token"),
    })
}

fn text_field(payload: &serde_json::Value, name: &str) -> Option<String> {
    payload
        .get(name)
        .and_then(|value| value.as_str())
        .map(str::to_string)
}

#[derive(Deserialize)]
struct ProviderRefusal {
    error: String,
    #[serde(default)]
    error_description: Option<String>,
}

fn refusal_message(code: u16, body: &str) -> String {
    let Ok(refusal) = serde_json::from_str::<ProviderRefusal>(body) else {
        return format!("le fournisseur a refusé le code ({code})");
    };
    let description = refusal
        .error_description
        .filter(|value| !value.trim().is_empty());
    match description {
        Some(description) => {
            format!(
                "le fournisseur a refusé le code ({code}) : {} ({description})",
                refusal.error
            )
        }
        None => format!(
            "le fournisseur a refusé le code ({code}) : {}",
            refusal.error
        ),
    }
}

/// `true` lorsque l'URL publique du service pointe sur la boucle locale HTTP
/// (`http://127.0.0.1`, `http://localhost` ou `http://[::1]`). Les clients
/// Google « Application de bureau » n'acceptent que ce type de redirection ;
/// dès que le service est exposé en HTTPS (serveur / webmail), un client
/// « Application Web » est requis.
pub fn is_loopback_url(url: &str) -> bool {
    let Ok(parsed) = Url::parse(url) else {
        return false;
    };
    if parsed.scheme() != "http" {
        return false;
    }
    matches!(
        parsed.host_str(),
        Some("127.0.0.1" | "localhost" | "[::1]" | "::1")
    )
}

/// Fournisseurs OAuth2 pour lesquels le serveur porte un identifiant
/// d'application configuré via `LAVANDE_MAIL_<PROVIDER>_CLIENT_ID`.
pub fn server_configured_providers() -> Vec<&'static str> {
    let mut providers = Vec::new();
    for provider in ["google", "microsoft"] {
        if env_provider_credentials(provider).0.is_some() {
            providers.push(provider);
        }
    }
    providers
}

pub(crate) fn env_provider_credentials(provider: &str) -> (Option<String>, Option<String>) {
    let upper = provider.to_uppercase();
    let client_id = env::var(format!("LAVANDE_MAIL_{upper}_CLIENT_ID"))
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let client_secret = env::var(format!("LAVANDE_MAIL_{upper}_CLIENT_SECRET"))
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    (client_id, client_secret)
}

async fn load_saved_provider_credentials(
    state: &AppState,
    provider: &str,
) -> Result<Option<(String, String)>, ApiError> {
    if matches!(
        provider.to_ascii_lowercase().as_str(),
        "google" | "microsoft"
    ) {
        state.oauth_provider_credentials(provider).await
    } else {
        Ok(None)
    }
}

fn provider_of(
    request: &StartRequest,
    public_url: &str,
    saved_creds: Option<(String, String)>,
) -> Result<Provider, ApiError> {
    let provider = request.provider.to_ascii_lowercase();
    let (auth_default, token_default, scope_default) = match provider.as_str() {
        "google" => (GOOGLE_AUTH, GOOGLE_TOKEN, GOOGLE_SCOPE),
        "microsoft" => (MICROSOFT_AUTH, MICROSOFT_TOKEN, MICROSOFT_SCOPE),
        "custom" => ("", "", ""),
        other => {
            return Err(ApiError::bad_request(
                "config",
                format!("fournisseur OAuth2 inconnu : « {other} »"),
            ))
        }
    };
    let auth_endpoint = request
        .auth_endpoint
        .clone()
        .unwrap_or_else(|| auth_default.to_string());
    let token_endpoint = request
        .token_endpoint
        .clone()
        .unwrap_or_else(|| token_default.to_string());
    if auth_endpoint.is_empty() || token_endpoint.is_empty() {
        return Err(ApiError::bad_request(
            "config",
            "fournisseur « custom » : auth_endpoint et token_endpoint sont obligatoires",
        ));
    }
    let (env_id, env_secret) = env_provider_credentials(&provider);
    let (saved_id, saved_secret) = match saved_creds {
        Some((id, secret)) => (Some(id), (!secret.is_empty()).then_some(secret)),
        None => (None, None),
    };
    let req_id = request
        .client_id
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    let req_secret = request
        .client_secret
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string);
    // En mode client/serveur (URL publique non-loopback), le serveur Google
    // configuré (client « Application Web » via env ou coffre) prime sur tout
    // identifiant envoyé par le client : un client ancien embarquant le client
    // Desktop échouerait autrement chez Google avec « Accès bloqué : demande non valide ».
    let (client_id, client_secret) = if provider == "google" && !is_loopback_url(public_url) {
        if let Some(server_id) = env_id {
            (server_id, env_secret)
        } else if let Some(vault_id) = saved_id {
            (vault_id, saved_secret)
        } else if let Some(manual_id) = req_id {
            (manual_id, req_secret)
        } else {
            return Err(ApiError::bad_request(
                "config",
                format!(
                    "aucun identifiant Google « Application Web » configuré pour ce serveur : \
                     crée un client Web avec l'URI de redirection {public_url}/api/oauth/callback, \
                     puis renseigne client_id et client_secret (ou configure-les dans Réglages → Comptes, \
                     ou via LAVANDE_MAIL_GOOGLE_CLIENT_ID et LAVANDE_MAIL_GOOGLE_CLIENT_SECRET sur le serveur)"
                ),
            ));
        }
    } else {
        let client_id = req_id.or(env_id).or(saved_id).ok_or_else(|| {
            ApiError::bad_request(
                "config",
                format!(
                    "aucun identifiant d'application pour « {provider} » : renseigne client_id \
                     (ou LAVANDE_MAIL_{}_CLIENT_ID)",
                    provider.to_uppercase()
                ),
            )
        })?;
        let client_secret = req_secret.or(env_secret).or(saved_secret);
        (client_id, client_secret)
    };
    Ok(Provider {
        auth_endpoint,
        token_endpoint,
        scope: request
            .scope
            .clone()
            .unwrap_or_else(|| scope_default.to_string()),
        client_id,
        client_secret,
    })
}

fn authorize_url(
    provider: &Provider,
    redirect_uri: &str,
    oauth_state: &str,
    challenge: &str,
) -> Result<String, ApiError> {
    let mut url = Url::parse(&provider.auth_endpoint).map_err(|error| {
        ApiError::bad_request("config", format!("auth_endpoint invalide : {error}"))
    })?;
    {
        let mut query = url.query_pairs_mut();
        query.append_pair("response_type", "code");
        query.append_pair("client_id", &provider.client_id);
        query.append_pair("redirect_uri", redirect_uri);
        query.append_pair("scope", &provider.scope);
        query.append_pair("state", oauth_state);
        query.append_pair("code_challenge", challenge);
        query.append_pair("code_challenge_method", "S256");
        if provider.auth_endpoint == GOOGLE_AUTH {
            query.append_pair("access_type", "offline");
            query.append_pair("prompt", "consent");
        }
    }
    Ok(url.to_string())
}

fn mark_by_state(state: &AppState, oauth_state: Option<&str>, outcome: Result<String, String>) {
    let Some(oauth_state) = oauth_state else {
        return;
    };
    state.sessions().with_matching(
        |session| session.state == oauth_state,
        |session| {
            session.outcome = match outcome {
                Ok(account) => Outcome::Done(account),
                Err(error) => Outcome::Failed(error),
            };
            Some(())
        },
    );
}

fn page(title: &str, message: &str, success: bool) -> String {
    let accent = if success { "#3f9d6b" } else { "#b0455c" };
    let safe_title = escape(title);
    let safe_message = escape(message);
    format!(
        "<!doctype html><html lang=\"fr\"><head><meta charset=\"utf-8\">\
         <meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">\
         <title>Lavande — {safe_title}</title></head>\
         <body style=\"margin:0;min-height:100vh;display:grid;place-items:center;\
         font:16px/1.5 system-ui,sans-serif;background:#faf8ff;color:#241d33\">\
         <main style=\"max-width:420px;padding:32px;text-align:center\">\
         <div style=\"width:48px;height:48px;margin:0 auto 16px;border-radius:16px;\
         background:{accent};color:#fff;display:grid;place-items:center;font-size:24px\">\
         {mark}</div><h1 style=\"font-size:20px;margin:0 0 8px\">{safe_title}</h1>\
         <p style=\"margin:0;color:#5b5370\">{safe_message}</p></main></body></html>",
        mark = if success { "✓" } else { "!" }
    )
}

fn escape(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

pub(crate) fn token(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    rand::thread_rng().fill_bytes(&mut buffer);
    URL_SAFE_NO_PAD.encode(buffer)
}

pub fn slug(email: &str) -> String {
    let slug: String = email
        .to_ascii_lowercase()
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() {
                character
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "compte".to_string()
    } else {
        trimmed
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pending(interval: u64) -> (u64, Instant) {
        match device_pending("device-abc", interval) {
            Outcome::DevicePending {
                interval,
                next_poll,
                ..
            } => (interval, next_poll),
            _ => panic!("session en attente de code attendue"),
        }
    }

    #[test]
    fn an_authorization_pending_reply_leaves_the_code_to_be_typed() {
        assert!(matches!(
            device_reply(400, r#"{"error":"authorization_pending"}"#),
            DevicePollReply::Pending
        ));
    }

    #[test]
    fn a_slow_down_reply_pushes_the_next_poll_five_seconds_further() {
        assert!(matches!(
            device_reply(400, r#"{"error":"slow_down"}"#),
            DevicePollReply::SlowDown
        ));
        let (interval, next_poll) = pending(SLOW_DOWN_STEP);
        assert_eq!(interval, SLOW_DOWN_STEP);
        assert!(next_poll > Instant::now() + Duration::from_secs(4));
    }

    #[test]
    fn an_immediate_poll_is_due_at_once() {
        let (_, next_poll) = pending(0);
        assert!(next_poll <= Instant::now());
    }

    #[test]
    fn a_granted_token_endpoint_reply_carries_the_three_tokens() {
        let reply = device_reply(
            200,
            r#"{"access_token":"acces","refresh_token":"rafraichit","id_token":"jeton"}"#,
        );
        let DevicePollReply::Granted(exchange) = reply else {
            panic!("jeton attendu");
        };
        assert_eq!(exchange.refresh_token, "rafraichit");
        assert_eq!(exchange.access_token.as_deref(), Some("acces"));
        assert_eq!(exchange.id_token.as_deref(), Some("jeton"));
    }

    #[test]
    fn a_grant_without_a_refresh_token_is_refused() {
        let reply = device_reply(200, r#"{"access_token":"acces"}"#);
        let DevicePollReply::Refused(message) = reply else {
            panic!("refus attendu");
        };
        assert!(message.contains("accès hors ligne"), "{message}");
    }

    #[test]
    fn an_expired_code_is_a_definitive_refusal() {
        let reply = device_reply(400, r#"{"error":"expired_token"}"#);
        let DevicePollReply::Refused(message) = reply else {
            panic!("refus attendu");
        };
        assert!(message.contains("expiré"), "{message}");
    }

    #[test]
    fn a_declined_consent_is_a_definitive_refusal() {
        let reply = device_reply(400, r#"{"error":"authorization_declined"}"#);
        let DevicePollReply::Refused(message) = reply else {
            panic!("refus attendu");
        };
        assert!(message.contains("refusée"), "{message}");
    }

    #[test]
    fn an_unknown_provider_error_is_quoted_as_is() {
        let reply = device_reply(400, r#"{"error":"invalid_client"}"#);
        let DevicePollReply::Refused(message) = reply else {
            panic!("refus attendu");
        };
        assert!(message.contains("invalid_client"), "{message}");
    }

    #[test]
    fn loopback_url_recognizes_local_http_only() {
        assert!(is_loopback_url("http://127.0.0.1:8790"));
        assert!(is_loopback_url("http://localhost:8790"));
        assert!(is_loopback_url("http://[::1]:8790"));
        assert!(!is_loopback_url("https://lavande.int.lanro.eu"));
        assert!(!is_loopback_url("https://127.0.0.1:8790"));
        assert!(!is_loopback_url("not a url"));
    }

    /// Seule une URL de boucle locale remplace le point `devicecode` Microsoft :
    /// un hôte arbitraire fourni par l'appelant est ignoré.
    #[test]
    fn only_a_loopback_device_endpoint_overrides_the_microsoft_one() {
        assert_eq!(
            device_endpoint_url(Some("http://127.0.0.1:8790/devicecode")),
            "http://127.0.0.1:8790/devicecode"
        );
        assert_eq!(
            device_endpoint_url(Some("http://localhost:9000/devicecode")),
            "http://localhost:9000/devicecode"
        );
        assert_eq!(
            device_endpoint_url(Some("https://exemple.test/devicecode")),
            MICROSOFT_DEVICE
        );
        assert_eq!(
            device_endpoint_url(Some("https://127.0.0.1/devicecode")),
            MICROSOFT_DEVICE
        );
        assert_eq!(device_endpoint_url(None), MICROSOFT_DEVICE);
    }

    #[test]
    fn google_on_https_server_requires_web_client_with_clear_error() {
        let request = StartRequest {
            provider: "google".to_string(),
            email: "roman@gmail.com".to_string(),
            label: "Gmail".to_string(),
            id: None,
            imap: Endpoint {
                host: "imap.gmail.com".to_string(),
                port: 993,
                encryption: lavande_mail::config::Encryption::Tls,
            },
            smtp: Endpoint {
                host: "smtp.gmail.com".to_string(),
                port: 465,
                encryption: lavande_mail::config::Encryption::Tls,
            },
            client_id: None,
            client_secret: None,
            scope: None,
            token_endpoint: None,
            auth_endpoint: None,
            device_endpoint: None,
        };
        // Sans variable d'env serveur ni client_id manuel : message actionnable.
        if env::var("LAVANDE_MAIL_GOOGLE_CLIENT_ID").is_err() {
            let Err(error) = provider_of(&request, "https://lavande.int.lanro.eu", None) else {
                panic!("erreur attendue sans client Web Google");
            };
            assert!(
                error.message().contains("Application Web"),
                "{}",
                error.message()
            );
            assert!(
                error
                    .message()
                    .contains("https://lavande.int.lanro.eu/api/oauth/callback"),
                "{}",
                error.message()
            );
        }
    }

    #[test]
    fn google_on_https_server_accepts_saved_vault_web_client() {
        if env::var("LAVANDE_MAIL_GOOGLE_CLIENT_ID").is_ok() {
            return;
        }
        let request = StartRequest {
            provider: "google".to_string(),
            email: "roman@gmail.com".to_string(),
            label: "Gmail".to_string(),
            id: None,
            imap: Endpoint {
                host: "imap.gmail.com".to_string(),
                port: 993,
                encryption: lavande_mail::config::Encryption::Tls,
            },
            smtp: Endpoint {
                host: "smtp.gmail.com".to_string(),
                port: 465,
                encryption: lavande_mail::config::Encryption::Tls,
            },
            client_id: None,
            client_secret: None,
            scope: None,
            token_endpoint: None,
            auth_endpoint: None,
            device_endpoint: None,
        };
        let provider = provider_of(
            &request,
            "https://lavande.int.lanro.eu",
            Some((
                "vault-web.apps.googleusercontent.com".to_string(),
                "GOCSPX-vault-secret".to_string(),
            )),
        )
        .expect("client Web du coffre accepté");
        assert_eq!(provider.client_id, "vault-web.apps.googleusercontent.com");
        assert_eq!(
            provider.client_secret.as_deref(),
            Some("GOCSPX-vault-secret")
        );
    }

    #[test]
    fn google_on_https_server_accepts_manual_web_client_when_env_unset() {
        if env::var("LAVANDE_MAIL_GOOGLE_CLIENT_ID").is_ok() {
            return;
        }
        let request = StartRequest {
            provider: "google".to_string(),
            email: "roman@gmail.com".to_string(),
            label: "Gmail".to_string(),
            id: None,
            imap: Endpoint {
                host: "imap.gmail.com".to_string(),
                port: 993,
                encryption: lavande_mail::config::Encryption::Tls,
            },
            smtp: Endpoint {
                host: "smtp.gmail.com".to_string(),
                port: 465,
                encryption: lavande_mail::config::Encryption::Tls,
            },
            client_id: Some("web-client.apps.googleusercontent.com".to_string()),
            client_secret: Some("GOCSPX-web-secret".to_string()),
            scope: None,
            token_endpoint: None,
            auth_endpoint: None,
            device_endpoint: None,
        };
        let provider = provider_of(&request, "https://lavande.int.lanro.eu", None)
            .expect("client Web accepté");
        assert_eq!(provider.client_id, "web-client.apps.googleusercontent.com");
        assert_eq!(provider.client_secret.as_deref(), Some("GOCSPX-web-secret"));
    }
}
