use std::fs;
use std::io::ErrorKind;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;

use axum::http::{Method, StatusCode};
use reqwest::{redirect::Policy, Client};
use serde::de::DeserializeOwned;
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::OnceCell;
use tokio::time::timeout;
use url::Url;
use zeroize::Zeroizing;

use super::{Capability, Manifest};
use crate::error::ApiError;
use crate::private_file::write_private;
use crate::routes::calendars::is_public_ip;
use crate::secrets::{AccountSecrets, Secrets};
use crate::state::AppState;

pub struct Context {
    id: String,
    capabilities: Vec<Capability>,
    directory: PathBuf,
    secrets: Secrets,
}

impl Context {
    pub(super) fn new(manifest: Manifest, state: &AppState) -> Self {
        Self {
            id: manifest.id.to_owned(),
            capabilities: manifest.capabilities.to_vec(),
            directory: manifest.directory(state),
            secrets: state.secrets().clone(),
        }
    }

    pub(super) fn for_package(state: &AppState, id: &str, permissions: &[Capability]) -> Self {
        Self {
            id: format!("package:{id}"),
            capabilities: permissions.to_vec(),
            directory: state.data_dir().to_path_buf(),
            secrets: state.secrets().clone(),
        }
    }

    fn require(&self, capability: Capability) -> Result<(), ApiError> {
        if self.capabilities.contains(&capability) {
            Ok(())
        } else {
            Err(ApiError::new(
                StatusCode::FORBIDDEN,
                "extension",
                "Accès non déclaré.",
            ))
        }
    }

    pub fn settings<T: DeserializeOwned>(&self) -> Result<Option<T>, ApiError> {
        self.require(Capability::Settings)?;
        read_json(&self.directory.join("settings.json"))
    }

    pub fn save_settings(&self, value: &impl Serialize) -> Result<(), ApiError> {
        self.require(Capability::Settings)?;
        write_json(&self.directory.join("settings.json"), value)
    }

    fn secret_id(&self) -> Result<String, ApiError> {
        self.require(Capability::Credentials)?;
        // Le trousseau du bureau est commun aux instances de l’utilisateur.
        let scope = Sha256::digest(
            self.directory
                .canonicalize()?
                .as_os_str()
                .as_encoded_bytes(),
        );
        Ok(format!("extension:{}:{scope:x}", self.id))
    }

    pub async fn connection(&self) -> Result<Option<Connection<'_>>, ApiError> {
        match self.secrets.get(&self.secret_id()?).await? {
            Some(AccountSecrets::Extension {
                binding,
                destination,
                token,
            }) => self.bind(&destination, token, binding).map(Some),
            None => Ok(None),
            _ => Err(ApiError::conflict(
                "extension",
                "Entrée de coffre incompatible.",
            )),
        }
    }

    pub fn prepare(&self, destination: &str, token: String) -> Result<Connection<'_>, ApiError> {
        self.bind(
            destination,
            token,
            format!("{:032x}", rand::random::<u128>()),
        )
    }

    fn bind(
        &self,
        destination: &str,
        token: String,
        binding: String,
    ) -> Result<Connection<'_>, ApiError> {
        self.require(Capability::Credentials)?;
        let token = Zeroizing::new(token);
        if token.is_empty() || token.len() > 4096 || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err(ApiError::bad_request("extension", "Jeton invalide."));
        }
        Ok(Connection {
            context: self,
            binding,
            url: origin(destination)?,
            token,
            http: OnceCell::new(),
        })
    }

    pub async fn clear_credential(&self) -> Result<(), ApiError> {
        self.secrets.delete(&self.secret_id()?).await
    }
}

pub struct Connection<'a> {
    context: &'a Context,
    binding: String,
    url: Url,
    token: Zeroizing<String>,
    http: OnceCell<Client>,
}

impl Connection<'_> {
    pub fn binding(&self) -> &str {
        &self.binding
    }

    pub fn destination(&self) -> &str {
        &self.url[..url::Position::BeforePath]
    }

    pub async fn save(self) -> Result<(), ApiError> {
        self.context
            .secrets
            .put(
                &self.context.secret_id()?,
                &AccountSecrets::Extension {
                    binding: self.binding.clone(),
                    destination: self.destination().to_owned(),
                    token: self.token.to_string(),
                },
            )
            .await
    }

    pub async fn request(
        &self,
        method: Method,
        path: &str,
        body: Option<Value>,
    ) -> Result<(StatusCode, Vec<u8>), ApiError> {
        self.context.require(Capability::Network)?;
        if method != Method::GET {
            self.context.require(Capability::RemoteWrite)?;
        }
        let invalid = || ApiError::bad_request("extension", "Requête de service invalide.");
        if !matches!(
            method,
            Method::GET | Method::POST | Method::PUT | Method::PATCH | Method::DELETE
        ) || !path.starts_with('/')
        {
            return Err(invalid());
        }
        let target = self.url.join(path).map_err(|_| invalid())?;
        if target.origin() != self.url.origin()
            || !target.username().is_empty()
            || target.password().is_some()
            || target.fragment().is_some()
        {
            return Err(invalid());
        }
        let http = self
            .http
            .get_or_try_init(|| pinned_client(&self.url))
            .await?;
        let mut request = http
            .request(method, target)
            .bearer_auth(self.token.as_str())
            .header("Accept", "application/json")
            .header("X-Requested-With", "XMLHttpRequest");
        if let Some(value) = body {
            request = request
                .header("Content-Type", "application/json")
                .body(value.to_string());
        }
        let response = request.send().await.map_err(unavailable)?;
        let status = response.status();
        if !status.is_success() {
            return Ok((status, Vec::new()));
        }
        Ok((status, read_limited(response, 2 * 1024 * 1024).await?))
    }
}

pub(super) async fn read_limited(
    mut response: reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, ApiError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(unavailable)? {
        if bytes.len() + chunk.len() > limit {
            return Err(ApiError::gateway("extension", "Réponse trop volumineuse."));
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(super) fn origin(input: &str) -> Result<Url, ApiError> {
    let invalid = || {
        ApiError::bad_request(
            "extension",
            "Indiquez un domaine HTTPS public, sans chemin ni identifiants (port 443).",
        )
    };
    let input = input.trim();
    let url = Url::parse(input).map_err(|_| invalid())?;
    let authority = input.split_once("://").ok_or_else(invalid)?.1;
    if authority.starts_with('/')
        || authority
            .strip_suffix('/')
            .unwrap_or(authority)
            .contains('/')
    {
        return Err(invalid());
    }
    if url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || input.contains(['@', '\\'])
        || input.chars().any(char::is_whitespace)
    {
        return Err(invalid());
    }
    #[cfg(test)]
    if url.scheme() == "http" && url.host_str() == Some("127.0.0.1") && url.port().is_some() {
        return Ok(url);
    }
    let domain = url.domain().ok_or_else(invalid)?;
    if url.scheme() != "https"
        || url.port().is_some()
        || !domain.contains('.')
        || domain.ends_with('.')
        || domain.ends_with(".localhost")
        || domain.ends_with(".local")
    {
        return Err(invalid());
    }
    Ok(url)
}

fn public(ip: IpAddr) -> bool {
    if !is_public_ip(ip) {
        return false;
    }
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            a < 224 && !(a == 198 && matches!(b, 18 | 19)) && !(a == 192 && b == 0 && c == 0)
        }
        IpAddr::V6(v6) => {
            let [first, second, ..] = v6.segments();
            (0x2000..=0x3fff).contains(&first)
                && first != 0x2002
                && !(first == 0x2001 && (second < 0x200 || second == 0xdb8))
        }
    }
}

fn public_only(addresses: &[SocketAddr]) -> bool {
    !addresses.is_empty() && addresses.iter().all(|addr| public(addr.ip()))
}

pub(super) async fn pinned_client(url: &Url) -> Result<Client, ApiError> {
    let host = url.host_str().expect("origine validée");
    let port = url.port_or_known_default().expect("port HTTPS");
    let dns_error = || ApiError::gateway("extension", "Résolution du service impossible.");
    let addresses: Vec<SocketAddr> = timeout(
        Duration::from_secs(4),
        tokio::net::lookup_host((host, port)),
    )
    .await
    .map_err(|_| dns_error())?
    .map_err(|_| dns_error())?
    .collect();
    let test_server = cfg!(test) && host == "127.0.0.1" && url.scheme() == "http";
    if !test_server && !public_only(&addresses) {
        return Err(ApiError::bad_request(
            "extension",
            "Destination locale, privée ou réservée refusée.",
        ));
    }
    Client::builder()
        .no_proxy()
        .https_only(!test_server)
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .resolve_to_addrs(host, &addresses)
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(unavailable)
}

fn unavailable(_: reqwest::Error) -> ApiError {
    ApiError::transport("extension", "Service injoignable ou délai dépassé.")
}

pub(super) fn read_json<T: DeserializeOwned>(path: &Path) -> Result<Option<T>, ApiError> {
    match fs::read(path) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map(Some)
            .map_err(|_| ApiError::internal("extension", "Configuration illisible.")),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

#[cfg(test)]
mod tests;

pub(super) fn write_json(path: &Path, value: &impl Serialize) -> Result<(), ApiError> {
    let bytes = serde_json::to_vec(value)
        .map_err(|_| ApiError::internal("extension", "Configuration invalide."))?;
    write_private(path, &bytes)
}
