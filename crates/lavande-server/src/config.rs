//! Configuration du serveur headless, entièrement issue de l'environnement :
//! l'unité systemd n'a pas de ligne de commande à maintenir, et l'exploitant
//! règle tout par `Environment=`/`LoadCredential=` sans reconstruire le binaire.
//!
//! Les résolutions pures sont séparées de `from_env` pour être testables sans
//! muter l'environnement du processus, que les tests partagent.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

use lavande_mail::tls::TlsOptions;

/// Loopback par défaut : le nginx du CT 150 est le seul à joindre le serveur,
/// qui ne doit jamais être exposé directement (plan §9).
const DEFAULT_BIND: &str = "127.0.0.1:8795";

pub struct Config {
    pub bind: String,
    pub data_dir: PathBuf,
    pub webmail_dir: PathBuf,
    pub tls: TlsOptions,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        let data_dir = resolve_data_dir(
            env_value("LAVANDE_SERVER_DATA_DIR"),
            env_value("XDG_DATA_HOME"),
            env_value("HOME"),
        )?;
        Ok(Self {
            bind: env_value("LAVANDE_SERVER_BIND").unwrap_or_else(|| DEFAULT_BIND.to_string()),
            webmail_dir: resolve_webmail_dir(env_value("LAVANDE_SERVER_WEBMAIL_DIR"), &data_dir),
            tls: tls_options()?,
            data_dir,
        })
    }
}

/// Une variable vide (`Environment=FOO=` dans systemd) vaut absente : elle ne
/// doit ni produire un chemin vide ni désactiver un défaut.
fn env_value(name: &str) -> Option<String> {
    env::var(name)
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

/// `LAVANDE_SERVER_DATA_DIR`, puis la convention XDG, puis `~/.local/share` :
/// même ordre que le démon local, pour qu'un utilisateur retrouve ses données
/// là où il les attend.
fn resolve_data_dir(
    server: Option<String>,
    xdg: Option<String>,
    home: Option<String>,
) -> Result<PathBuf, String> {
    if let Some(dir) = server {
        return Ok(PathBuf::from(dir));
    }
    if let Some(base) = xdg {
        return Ok(PathBuf::from(base).join("lavande-server"));
    }
    if let Some(home) = home {
        return Ok(PathBuf::from(home).join(".local/share/lavande-server"));
    }
    Err(
        "LAVANDE_SERVER_DATA_DIR, XDG_DATA_HOME et HOME sont tous absents : impossible de \
         situer le répertoire de données"
            .to_string(),
    )
}

/// Le bundle Webmail est une sortie de build (`npm run build:webmail`) : par
/// défaut il vit dans le répertoire de données, à côté des bases, pour qu'un
/// déploiement tienne dans un seul chemin sauvegardé.
fn resolve_webmail_dir(webmail: Option<String>, data_dir: &Path) -> PathBuf {
    match webmail {
        Some(dir) => PathBuf::from(dir),
        None => data_dir.join("webmail"),
    }
}

/// Miroir de `tls_options` du démon local : un hôte auto-hébergé peut faire
/// confiance à une autorité privée pour joindre son propre IMAP.
fn tls_options() -> Result<TlsOptions, String> {
    match env_value("LAVANDE_MAIL_EXTRA_ROOTS") {
        Some(path) => {
            let pem = fs::read(&path).map_err(|error| format!("lecture de {path} : {error}"))?;
            Ok(TlsOptions {
                extra_roots_pem: vec![pem],
            })
        }
        None => Ok(TlsOptions::default()),
    }
}

#[cfg(test)]
mod tests {
    use super::{resolve_data_dir, resolve_webmail_dir};
    use std::path::Path;

    fn text(value: &str) -> Option<String> {
        Some(value.to_string())
    }

    #[test]
    fn le_repertoire_explicite_prime() {
        let dir = resolve_data_dir(text("/srv/lavande"), text("/xdg"), text("/home/roman"))
            .expect("répertoire");
        assert_eq!(dir, Path::new("/srv/lavande"));
    }

    #[test]
    fn xdg_serve_de_repli() {
        let dir = resolve_data_dir(None, text("/xdg"), text("/home/roman")).expect("répertoire");
        assert_eq!(dir, Path::new("/xdg/lavande-server"));
    }

    #[test]
    fn home_sert_de_dernier_repli() {
        let dir = resolve_data_dir(None, None, text("/home/roman")).expect("répertoire");
        assert_eq!(dir, Path::new("/home/roman/.local/share/lavande-server"));
    }

    #[test]
    fn tout_absent_est_une_erreur() {
        let error = resolve_data_dir(None, None, None).expect_err("erreur attendue");
        assert!(error.contains("LAVANDE_SERVER_DATA_DIR"), "{error}");
    }

    #[test]
    fn le_webmail_suit_le_repertoire_de_donnees() {
        assert_eq!(
            resolve_webmail_dir(None, Path::new("/srv/lavande")),
            Path::new("/srv/lavande/webmail")
        );
        assert_eq!(
            resolve_webmail_dir(text("/opt/webmail"), Path::new("/srv/lavande")),
            Path::new("/opt/webmail")
        );
    }
}
