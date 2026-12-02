//! Client OIDC du Webmail : découverte du fournisseur, échange du code
//! d'autorisation, vérification de l'`id_token` et verrou mono-utilisateur.
//!
//! Rien n'est stocké côté serveur pour le fournisseur sauf la découverte et le
//! JWKS en mémoire : ce sont des données publiques qu'Authentik peut faire
//! tourner, et les relire à chaque connexion coûterait deux allers-retours sur
//! le chemin critique de l'ouverture du Webmail.

use std::sync::Mutex;
use std::time::Duration;

use axum::http::StatusCode;
use jsonwebtoken::jwk::JwkSet;
use jsonwebtoken::{decode, decode_header, Algorithm, DecodingKey, Validation};
use serde::Deserialize;

use crate::config::OidcConfig;

/// Authentik est sur le même réseau que l'hôte : au-delà de dix secondes il est
/// en panne, et faire attendre le navigateur plus longtemps ne changerait rien
/// au diagnostic.
const HTTP_TIMEOUT: Duration = Duration::from_secs(10);

/// Tolérance d'horloge sur `exp`/`nbf` : l'hôte et Authentik n'ont pas
/// forcément la même dérive, et refuser un jeton pour deux secondes d'écart
/// renverrait l'utilisateur en boucle sur la page de connexion.
const CLOCK_LEEWAY: u64 = 30;

/// Deux familles d'échec, parce qu'elles n'ont pas le même statut HTTP : le
/// fournisseur injoignable (502, l'exploitant doit regarder Authentik) et
/// l'identité refusée (401, la tentative est hostile ou périmée).
#[derive(Debug)]
pub enum OidcError {
    Provider(String),
    Identity(String),
}

impl OidcError {
    pub fn status(&self) -> StatusCode {
        match self {
            OidcError::Provider(_) => StatusCode::BAD_GATEWAY,
            OidcError::Identity(_) => StatusCode::UNAUTHORIZED,
        }
    }

    pub fn message(&self) -> &str {
        match self {
            OidcError::Provider(message) | OidcError::Identity(message) => message,
        }
    }
}

impl std::fmt::Display for OidcError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(self.message())
    }
}

/// Identité vérifiée d'un `id_token`, réduite à ce que le verrou et la session
/// utilisent. Ni l'`access_token` ni la signature ne sortent d'ici.
#[derive(Debug)]
pub struct Identity {
    pub sub: String,
    pub email: Option<String>,
    pub email_verified: bool,
}

pub struct Oidc {
    config: OidcConfig,
    http: reqwest::Client,
    /// Découverte + JWKS retenus en mémoire ; `None` tant qu'aucune connexion
    /// n'a eu lieu.
    provider: Mutex<Option<Provider>>,
}

#[derive(Clone)]
struct Provider {
    authorization_endpoint: String,
    token_endpoint: String,
    jwks: JwkSet,
}

impl Oidc {
    pub fn new(config: OidcConfig) -> Result<Self, String> {
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .map_err(|error| format!("client HTTP OIDC : {error}"))?;
        Ok(Self {
            config,
            http,
            provider: Mutex::new(None),
        })
    }

    pub fn config(&self) -> &OidcConfig {
        &self.config
    }

    /// Page d'autorisation à viser : la découverte est faite ici, avant
    /// l'écriture du `state`, pour qu'un Authentik injoignable ne laisse pas de
    /// ligne à purger.
    pub async fn authorization_endpoint(&self) -> Result<String, OidcError> {
        Ok(self.provider(false).await?.authorization_endpoint.clone())
    }

    /// Échange le code contre un `id_token`, puis n'en retient que l'identité
    /// vérifiée. L'`access_token` est délibérément jeté : le Webmail ne rappelle
    /// aucune API Authentik, et un jeton de plus dans `server.db` serait une
    /// surface de fuite sans usage.
    pub async fn exchange(
        &self,
        code: &str,
        redirect_uri: &str,
        verifier: &str,
        nonce: &str,
    ) -> Result<Identity, OidcError> {
        let provider = self.provider(false).await?;
        let response = self
            .http
            .post(&provider.token_endpoint)
            .form(&[
                ("grant_type", "authorization_code"),
                ("code", code),
                ("redirect_uri", redirect_uri),
                ("client_id", self.config.client_id.as_str()),
                ("client_secret", self.config.client_secret.as_str()),
                ("code_verifier", verifier),
            ])
            .send()
            .await
            .map_err(|error| {
                OidcError::Provider(format!("échange du code impossible : {error}"))
            })?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if !status.is_success() {
            // Le corps peut contenir le `client_secret` refusé : il n'est jamais
            // journalisé, seul le statut l'est.
            return Err(OidcError::Provider(format!(
                "le fournisseur OIDC refuse l'échange du code ({status})"
            )));
        }
        let tokens: TokenResponse = serde_json::from_str(&body).map_err(|error| {
            OidcError::Provider(format!("réponse du fournisseur OIDC illisible : {error}"))
        })?;
        let id_token = tokens.id_token.ok_or_else(|| {
            OidcError::Provider(
                "réponse du fournisseur OIDC sans id_token : le scope openid est-il accordé ?"
                    .to_string(),
            )
        })?;
        match verify(&provider, &self.config, &id_token, nonce) {
            Ok(identity) => Ok(identity),
            Err(error) => {
                // Rotation de clés : le JWKS en cache peut précéder le `kid` qui
                // vient de signer. Un seul second essai, avec découverte refaite,
                // pour ne pas transformer une panne d'Authentik en boucle.
                tracing::info!(error = %error, "vérification de l'id_token en échec : JWKS rafraîchi");
                let refreshed = self.provider(true).await?;
                verify(&refreshed, &self.config, &id_token, nonce)
            }
        }
    }

    /// Verrou mono-utilisateur (plan §5). `owner_sub` prime sur `owner_email` :
    /// le `sub` ne change pas quand l'adresse change, et il n'est jamais
    /// revendiqué par un autre compte (`sub_mode=hashed_user_id`).
    pub fn is_owner(&self, identity: &Identity) -> bool {
        if let Some(owner_sub) = &self.config.owner_sub {
            return identity.sub == *owner_sub;
        }
        match (
            self.config.owner_email.as_deref(),
            identity.email.as_deref(),
            identity.email_verified,
        ) {
            (Some(owner), Some(email), true) => email.eq_ignore_ascii_case(owner),
            _ => false,
        }
    }

    async fn provider(&self, refresh: bool) -> Result<Provider, OidcError> {
        if !refresh {
            if let Some(cached) = self.cached()? {
                return Ok(cached);
            }
        }
        let fetched = self.discover().await?;
        *self.provider.lock().map_err(|_| {
            OidcError::Provider("cache de découverte OIDC empoisonné".to_string())
        })? = Some(fetched.clone());
        Ok(fetched)
    }

    fn cached(&self) -> Result<Option<Provider>, OidcError> {
        Ok(self
            .provider
            .lock()
            .map_err(|_| OidcError::Provider("cache de découverte OIDC empoisonné".to_string()))?
            .clone())
    }

    async fn discover(&self) -> Result<Provider, OidcError> {
        let url = format!("{}.well-known/openid-configuration", self.config.issuer);
        let document: DiscoveryDocument = self.get_json(&url).await?;
        if let Some(issuer) = &document.issuer {
            if !issuer_matches(issuer, &self.config.issuer) {
                return Err(OidcError::Provider(format!(
                    "découverte OIDC incohérente : issuer « {issuer} » au lieu de « {} »",
                    self.config.issuer
                )));
            }
        }
        let jwks = self.get_json(&document.jwks_uri).await?;
        Ok(Provider {
            authorization_endpoint: document.authorization_endpoint,
            token_endpoint: document.token_endpoint,
            jwks,
        })
    }

    async fn get_json<T: for<'de> Deserialize<'de>>(&self, url: &str) -> Result<T, OidcError> {
        let response = self.http.get(url).send().await.map_err(|error| {
            OidcError::Provider(format!("fournisseur OIDC injoignable sur {url} : {error}"))
        })?;
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        if !status.is_success() {
            return Err(OidcError::Provider(format!(
                "fournisseur OIDC en erreur sur {url} ({status})"
            )));
        }
        serde_json::from_str(&body).map_err(|error| {
            OidcError::Provider(format!("réponse OIDC illisible sur {url} : {error}"))
        })
    }
}

/// Claims retenus de l'`id_token`. `iss`, `aud` et `exp` sont validés par
/// `jsonwebtoken` ; les autres ne servent qu'au verrou et à la session.
#[derive(Debug, Deserialize)]
struct Claims {
    sub: String,
    #[serde(default)]
    email: Option<String>,
    #[serde(default)]
    email_verified: Option<bool>,
    #[serde(default)]
    nonce: Option<String>,
}

#[derive(Debug, Deserialize)]
struct DiscoveryDocument {
    issuer: Option<String>,
    authorization_endpoint: String,
    token_endpoint: String,
    jwks_uri: String,
}

#[derive(Debug, Deserialize)]
struct TokenResponse {
    id_token: Option<String>,
}

/// Vérifie signature, issuer, audience et expiration, puis le `nonce`.
///
/// `set_issuer` reçoit les deux écritures de l'issuer : Authentik publie le sien
/// avec un `/` final que l'exploitant écrit rarement, et une comparaison
/// stricte refuserait alors tous les jetons.
fn verify(
    provider: &Provider,
    config: &OidcConfig,
    id_token: &str,
    nonce: &str,
) -> Result<Identity, OidcError> {
    let header = decode_header(id_token).map_err(|error| {
        OidcError::Identity(format!("en-tête de l'id_token illisible : {error}"))
    })?;
    let kid = header.kid.ok_or_else(|| {
        OidcError::Identity("id_token sans kid : la clé de signature est introuvable".to_string())
    })?;
    let jwk = provider
        .jwks
        .find(&kid)
        .ok_or_else(|| OidcError::Identity(format!("clé « {kid} » absente du JWKS")))?;
    let key = DecodingKey::from_jwk(jwk)
        .map_err(|error| OidcError::Identity(format!("clé « {kid} » inutilisable : {error}")))?;
    let alg = match header.alg {
        Algorithm::RS256
        | Algorithm::RS384
        | Algorithm::RS512
        | Algorithm::ES256
        | Algorithm::ES384
        | Algorithm::PS256
        | Algorithm::PS384
        | Algorithm::PS512 => header.alg,
        other => {
            return Err(OidcError::Identity(format!(
                "algorithme d'id_token non autorisé ({other:?}) : signature asymétrique requise"
            )));
        }
    };
    let issuers = [
        config.issuer.clone(),
        config.issuer.trim_end_matches('/').to_string(),
    ];
    let mut validation = Validation::new(alg);
    validation.set_audience(&[config.client_id.as_str()]);
    validation.set_issuer(&issuers);
    validation.leeway = CLOCK_LEEWAY;
    let claims = decode::<Claims>(id_token, &key, &validation)
        .map_err(|error| OidcError::Identity(format!("id_token refusé : {error}")))?
        .claims;
    if claims.nonce.as_deref() != Some(nonce) {
        return Err(OidcError::Identity(
            "nonce de l'id_token différent de celui émis : jeton rejoué".to_string(),
        ));
    }
    Ok(Identity {
        sub: claims.sub,
        email: claims.email,
        email_verified: claims.email_verified.unwrap_or(false),
    })
}

/// Comparaison d'issuer tolérante au `/` final, celui-là seul : l'hôte et le
/// chemin restent comparés au caractère près.
fn issuer_matches(claim: &str, configured: &str) -> bool {
    claim.trim_end_matches('/') == configured.trim_end_matches('/')
}

#[cfg(test)]
mod tests {
    use super::{issuer_matches, Identity, Oidc, OidcError};
    use crate::config::OidcConfig;
    use axum::http::StatusCode;

    fn config(owner_email: Option<&str>, owner_sub: Option<&str>) -> OidcConfig {
        OidcConfig {
            issuer: "https://auth.exemple.fr/application/o/lavande/".to_string(),
            client_id: "lavande".to_string(),
            client_secret: "secret".to_string(),
            owner_email: owner_email.map(str::to_string),
            owner_sub: owner_sub.map(str::to_string),
        }
    }

    fn identity(sub: &str, email: Option<&str>, verified: bool) -> Identity {
        Identity {
            sub: sub.to_string(),
            email: email.map(str::to_string),
            email_verified: verified,
        }
    }

    fn oidc(owner_email: Option<&str>, owner_sub: Option<&str>) -> Oidc {
        Oidc::new(config(owner_email, owner_sub)).expect("client")
    }

    #[test]
    fn l_issuer_se_compare_sans_son_slash_final() {
        assert!(issuer_matches(
            "https://auth.exemple.fr/application/o/lavande/",
            "https://auth.exemple.fr/application/o/lavande/"
        ));
        assert!(issuer_matches(
            "https://auth.exemple.fr/application/o/lavande",
            "https://auth.exemple.fr/application/o/lavande/"
        ));
        assert!(!issuer_matches(
            "https://auth.exemple.fr/application/o/autre/",
            "https://auth.exemple.fr/application/o/lavande/"
        ));
        assert!(!issuer_matches(
            "http://auth.exemple.fr/application/o/lavande/",
            "https://auth.exemple.fr/application/o/lavande/"
        ));
    }

    #[test]
    fn le_proprietaire_se_reconnait_par_email_verifie() {
        let client = oidc(Some("roman@mail.lanro.eu"), None);
        assert!(client.is_owner(&identity("abc", Some("Roman@mail.lanro.eu"), true)));
        assert!(!client.is_owner(&identity("abc", Some("roman@mail.lanro.eu"), false)));
        assert!(!client.is_owner(&identity("abc", Some("autre@mail.lanro.eu"), true)));
        assert!(!client.is_owner(&identity("abc", None, true)));
    }

    #[test]
    fn le_sub_prime_sur_l_email() {
        let client = oidc(Some("roman@mail.lanro.eu"), Some("sub-proprietaire"));
        assert!(client.is_owner(&identity("sub-proprietaire", None, false)));
        assert!(!client.is_owner(&identity("sub-autre", Some("roman@mail.lanro.eu"), true)));
    }

    #[test]
    fn les_echecs_du_fournisseur_et_de_l_identite_n_ont_pas_le_meme_statut() {
        assert_eq!(
            OidcError::Provider("panne".to_string()).status(),
            StatusCode::BAD_GATEWAY
        );
        assert_eq!(
            OidcError::Identity("refus".to_string()).status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(OidcError::Identity("refus".to_string()).message(), "refus");
    }
}
