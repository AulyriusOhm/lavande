//! Mode de connexion de la coquille : `local` (démon embarqué sur la boucle
//! locale) ou `remote` (client de `lavande-server`). L'état tient en deux
//! fichiers du répertoire de données, partagés avec le démon :
//! `connection.json` pour le mode et l'URL du serveur, `device-token` pour le
//! jeton d'appareil `lvd_…` (0600, jamais journalisé).

use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use serde::{Deserialize, Serialize};
use url::Url;

use lavande_mail_api::private_file;

pub const CONNECTION_FILE: &str = "connection.json";
pub const DEVICE_TOKEN_FILE: &str = "device-token";

/// Préfixe des jetons d'appareil émis par `lavande-server` (`lvd_` + 32 octets
/// en hexadécimal, soit 68 caractères).
const DEVICE_TOKEN_PREFIX: &str = "lvd_";
const DEVICE_TOKEN_HEX_LEN: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Local,
    Remote,
}

/// Contenu de `connection.json` : le mode, et l'URL du serveur en remote.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Connection {
    pub mode: Mode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub server_url: Option<String>,
}

impl Connection {
    pub fn local() -> Self {
        Self {
            mode: Mode::Local,
            server_url: None,
        }
    }

    /// Le démon embarqué ne sert que le mode local : un mode remote annoncé
    /// sans jeton d'appareil n'est pas utilisable, on garde alors le démon pour
    /// que l'app reste fonctionnelle.
    pub fn uses_embedded_daemon(&self, data_dir: &Path) -> bool {
        self.mode == Mode::Local || !has_token(data_dir)
    }
}

fn path_of(data_dir: &Path, name: &str) -> std::path::PathBuf {
    data_dir.join(name)
}

/// Lit `connection.json` ; absent, le mode est local (comportement historique).
/// Un fichier illisible est une erreur : le mode ne doit jamais être deviné.
pub fn load(data_dir: &Path) -> Result<Connection, String> {
    let path = path_of(data_dir, CONNECTION_FILE);
    let raw = match fs::read_to_string(&path) {
        Ok(raw) => raw,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Connection::local()),
        Err(error) => {
            return Err(format!("lecture de {} : {error}", path.display()));
        }
    };
    serde_json::from_str(&raw).map_err(|error| format!("{} illisible : {error}", path.display()))
}

/// Bascule en mode remote : écrit le jeton d'appareil puis l'URL du serveur,
/// tous deux atomiques et privés (`0600`). Le jeton d'abord : une écriture
/// interrompue laisse le mode local, jamais un remote sans jeton.
pub fn store(data_dir: &Path, server_url: &str, device_token: &str) -> Result<(), String> {
    let server_url = normalize_server_url(server_url)?;
    let device_token = validate_device_token(device_token)?;
    private_file::write_private(
        &path_of(data_dir, DEVICE_TOKEN_FILE),
        device_token.as_bytes(),
    )
    .map_err(|error| error.to_string())?;
    let connection = Connection {
        mode: Mode::Remote,
        server_url: Some(server_url),
    };
    let json = serde_json::to_vec(&connection).map_err(|error| error.to_string())?;
    private_file::write_private(&path_of(data_dir, CONNECTION_FILE), &json)
        .map_err(|error| error.to_string())
}

/// Repasse en mode local : les deux fichiers disparaissent, le démon embarqué
/// sera relancé au prochain démarrage.
pub fn disconnect(data_dir: &Path) -> Result<(), String> {
    for name in [CONNECTION_FILE, DEVICE_TOKEN_FILE] {
        let path = path_of(data_dir, name);
        match fs::remove_file(&path) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(format!("suppression de {} : {error}", path.display())),
        }
    }
    Ok(())
}

/// Vrai quand un jeton d'appareil non vide est présent.
pub fn has_token(data_dir: &Path) -> bool {
    read_token(data_dir).is_some()
}

/// Jeton d'appareil du serveur ; erreur s'il est absent ou vide.
pub fn device_token(data_dir: &Path) -> Result<String, String> {
    read_token(data_dir)
        .ok_or_else(|| "aucun jeton d'appareil : l'app n'est pas appairée à un serveur".to_string())
}

fn read_token(data_dir: &Path) -> Option<String> {
    let raw = fs::read_to_string(path_of(data_dir, DEVICE_TOKEN_FILE)).ok()?;
    let token = raw.trim();
    (!token.is_empty()).then(|| token.to_string())
}

/// Base HTTP(S) du serveur, sans slash final : `https://lavande.exemple` et
/// non `https://lavande.exemple/`.
fn normalize_server_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    let url = Url::parse(trimmed).map_err(|error| format!("URL serveur invalide : {error}"))?;
    match url.scheme() {
        "http" | "https" => {}
        scheme => return Err(format!("schéma non supporté : {scheme}")),
    }
    Ok(trimmed.trim_end_matches('/').to_string())
}

fn validate_device_token(raw: &str) -> Result<String, String> {
    let token = raw.trim();
    let Some(hex) = token.strip_prefix(DEVICE_TOKEN_PREFIX) else {
        return Err(format!(
            "jeton d'appareil sans préfixe {DEVICE_TOKEN_PREFIX}"
        ));
    };
    if hex.len() != DEVICE_TOKEN_HEX_LEN || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err(format!(
            "jeton d'appareil invalide : {DEVICE_TOKEN_HEX_LEN} chiffres hexadécimaux attendus après {DEVICE_TOKEN_PREFIX}"
        ));
    }
    Ok(token.to_string())
}

#[cfg(test)]
mod tests {
    use super::{
        device_token, disconnect, has_token, load, store, Connection, Mode, DEVICE_TOKEN_FILE,
    };
    use std::path::Path;

    const URL: &str = "https://lavande.exemple";
    const TOKEN: &str = "lvd_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    fn temp_dir() -> tempfile::TempDir {
        tempfile::tempdir().expect("répertoire temporaire")
    }

    fn assert_private(path: &Path) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(path)
                .expect("métadonnées")
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600, "{}", path.display());
        }
        #[cfg(not(unix))]
        let _ = path;
    }

    #[test]
    fn sans_fichier_le_mode_est_local() {
        let dir = temp_dir();
        assert_eq!(load(dir.path()).expect("chargement"), Connection::local());
        assert!(!has_token(dir.path()));
    }

    #[test]
    fn store_bascule_en_remote_et_ecrit_le_jeton_en_0600() {
        let dir = temp_dir();
        store(dir.path(), "  https://lavande.exemple/  ", TOKEN).expect("écriture");

        let connection = load(dir.path()).expect("chargement");
        assert_eq!(connection.mode, Mode::Remote);
        assert_eq!(connection.server_url.as_deref(), Some(URL));
        assert!(has_token(dir.path()));
        assert_eq!(device_token(dir.path()).expect("jeton"), TOKEN);
        assert_private(&dir.path().join(DEVICE_TOKEN_FILE));
        assert_private(&dir.path().join(super::CONNECTION_FILE));
        assert!(!connection.uses_embedded_daemon(dir.path()));
    }

    #[test]
    fn disconnect_revient_au_mode_local() {
        let dir = temp_dir();
        store(dir.path(), URL, TOKEN).expect("écriture");
        disconnect(dir.path()).expect("déconnexion");

        assert_eq!(load(dir.path()).expect("chargement"), Connection::local());
        assert!(!has_token(dir.path()));
        disconnect(dir.path()).expect("déconnexion idempotente");
    }

    #[test]
    fn device_token_absent_est_une_erreur() {
        let dir = temp_dir();
        assert!(device_token(dir.path()).is_err());
        std::fs::write(dir.path().join(super::DEVICE_TOKEN_FILE), "   ").expect("écriture");
        assert!(device_token(dir.path()).is_err());
    }

    #[test]
    fn remote_sans_jeton_garde_le_demon_embarque() {
        let dir = temp_dir();
        let connection = Connection {
            mode: Mode::Remote,
            server_url: Some(URL.to_string()),
        };
        assert!(connection.uses_embedded_daemon(dir.path()));
        assert!(Connection::local().uses_embedded_daemon(dir.path()));
    }

    #[test]
    fn refuse_une_url_non_http_ou_vide() {
        let dir = temp_dir();
        for url in ["ftp://lavande.exemple", "lavande.exemple", ""] {
            assert!(store(dir.path(), url, TOKEN).is_err(), "{url}");
        }
        assert_eq!(load(dir.path()).expect("chargement"), Connection::local());
    }

    #[test]
    fn refuse_un_jeton_d_appareil_invalide() {
        let dir = temp_dir();
        let courts = format!("lvd_{}", "a".repeat(63));
        for token in [
            "0123456789abcdef",
            "lvd_",
            "gvd_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
            courts.as_str(),
            "lvd_0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdezz",
        ] {
            assert!(store(dir.path(), URL, token).is_err(), "{token}");
        }
        assert!(!has_token(dir.path()));
    }
}
