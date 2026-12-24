use std::collections::BTreeMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use url::Url;

use super::super::{package, services};
use super::{bad, conflict, ApiError};

pub(super) const OFFICIAL: &str = "official";
const MAX_BYTES: usize = 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Bundle {
    public_key: String,
    index: String,
    packages: BTreeMap<String, String>,
}

fn bundle() -> &'static Bundle {
    static BUNDLE: OnceLock<Bundle> = OnceLock::new();
    BUNDLE.get_or_init(|| {
        serde_json::from_str(include_str!("official.json")).expect("catalogue embarqué")
    })
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Source {
    pub id: String,
    pub name: String,
    pub url: Option<String>,
    pub public_key: String,
    pub official: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Catalog {
    pub source: Source,
    pub items: Vec<package::Item>,
}

fn index_url(input: &str) -> Result<Url, ApiError> {
    let invalid = || bad("Indiquez l’URL HTTPS publique du fichier lavande-store.json.");
    if input.len() > 1024
        || input.contains(['@', '\\', '?', '#', '%'])
        || input.chars().any(char::is_whitespace)
    {
        return Err(invalid());
    }
    let url = Url::parse(input).map_err(|_| invalid())?;
    services::origin(&url[..url::Position::BeforePath])?;
    if !url.path().ends_with("/lavande-store.json")
        || url.path().contains("//")
        || url.as_str() != input
    {
        return Err(invalid());
    }
    Ok(url)
}

async fn fetch(url: &Url) -> Result<String, ApiError> {
    let failed = || ApiError::gateway("extension", "Téléchargement de la boutique impossible.");
    let client = services::pinned_client(url).await?;
    let response = client.get(url.clone()).send().await.map_err(|_| failed())?;
    if response.status() != reqwest::StatusCode::OK {
        return Err(failed());
    }
    let bytes = services::read_limited(response, MAX_BYTES).await?;
    String::from_utf8(bytes).map_err(|_| bad("Fichier de boutique non UTF-8."))
}

impl Catalog {
    pub fn bundled() -> Result<Self, ApiError> {
        let local = bundle();
        let (public_key, index) =
            package::verify_index(local.index.as_bytes(), Some(&local.public_key))?;
        Ok(Self {
            source: Source {
                id: OFFICIAL.into(),
                name: index.name,
                url: None,
                public_key,
                official: true,
            },
            items: index.packages,
        })
    }

    pub async fn download(input: &str, expected: Option<&str>) -> Result<Self, ApiError> {
        let url = index_url(input.trim())?;
        let raw = fetch(&url).await?;
        let (public_key, index) = package::verify_index(raw.as_bytes(), expected)?;
        for item in &index.packages {
            check_identity(&item.manifest.id, &public_key)?;
        }
        let id = package::sha256(format!("{url}\n{public_key}").as_bytes());
        Ok(Self {
            source: Source {
                id,
                name: index.name,
                url: Some(url.to_string()),
                public_key,
                official: false,
            },
            items: index.packages,
        })
    }

    pub async fn file(&self, id: &str, digest: &str) -> Result<(String, &package::Item), ApiError> {
        let item = self
            .items
            .iter()
            .find(|item| item.manifest.id == id && item.sha256 == digest)
            .ok_or_else(|| conflict("L’offre a changé. Actualisez la boutique."))?;
        let raw = if self.source.id == OFFICIAL {
            bundle()
                .packages
                .get(id)
                .cloned()
                .ok_or_else(|| bad("Paquet embarqué introuvable."))?
        } else {
            let url = index_url(self.source.url.as_deref().unwrap_or_default())?;
            let file = format!(
                "packages/{}-{}.lavande-ext",
                item.manifest.id, item.manifest.version
            );
            let target = url
                .join(&file)
                .map_err(|_| bad("Chemin du paquet invalide."))?;
            if target.origin() != url.origin() {
                return Err(bad("Origine du paquet invalide."));
            }
            fetch(&target).await?
        };
        if package::sha256(raw.as_bytes()) != digest {
            return Err(bad("Empreinte du paquet incorrecte."));
        }
        Ok((raw, item))
    }
}

pub(super) fn check_identity(id: &str, key: &str) -> Result<(), ApiError> {
    if matches!(id, "umbra" | "rspamd") && key != bundle().public_key {
        return Err(bad(
            "Cette extension exige la signature officielle de Lavande.",
        ));
    }
    Ok(())
}
