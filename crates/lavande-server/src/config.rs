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

/// ntfy du CT 150 (`deploy/lavande-server/README.md`) : le réveil push est
/// actif par défaut chez son exploitant, et `LAVANDE_NTFY_URL=` vide le coupe.
const DEFAULT_NTFY_URL: &str = "https://ntfy.int.lanro.eu";

pub struct Config {
    pub bind: String,
    pub data_dir: PathBuf,
    pub webmail_dir: PathBuf,
    pub tls: TlsOptions,
    /// `None` = mode Phase 1 exact : seul le jeton du démon ouvre l'API.
    pub oidc: Option<OidcConfig>,
    /// Base du ntfy des réveils push, `None` quand l'exploitant l'a coupée.
    pub ntfy: Option<String>,
}

/// Client OIDC confidentiel d'Authentik, plus le verrou mono-utilisateur
/// (plan §5). `Debug` est volontairement absent : il recopierait
/// `client_secret` dans le premier journal venu.
#[derive(Clone)]
pub struct OidcConfig {
    /// Issuer du fournisseur, normalisé avec son `/` final.
    pub issuer: String,
    pub client_id: String,
    pub client_secret: String,
    /// Identité admise : l'e-mail vérifié du propriétaire, ou son `sub`.
    pub owner_email: Option<String>,
    pub owner_sub: Option<String>,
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
            ntfy: resolve_ntfy_url(env::var("LAVANDE_NTFY_URL").ok()),
            oidc: resolve_oidc(
                env_value("LAVANDE_OIDC_ISSUER"),
                env_value("LAVANDE_OIDC_CLIENT_ID"),
                env_value("LAVANDE_OIDC_CLIENT_SECRET"),
                env_value("LAVANDE_OWNER_EMAIL"),
                env_value("LAVANDE_OWNER_SUB"),
            )?,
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

/// OIDC ne s'active que complet : l'exploitant qui n'a posé aucune variable
/// garde exactement le comportement de la Phase 1 (jeton du démon seul), celui
/// qui en a posé une partie a fait une faute de frappe, et un OIDC sans
/// propriétaire ouvrirait le Webmail à tout compte Authentik.
fn resolve_oidc(
    issuer: Option<String>,
    client_id: Option<String>,
    client_secret: Option<String>,
    owner_email: Option<String>,
    owner_sub: Option<String>,
) -> Result<Option<OidcConfig>, String> {
    match (issuer, client_id, client_secret) {
        (None, None, None) => {
            if owner_email.is_some() || owner_sub.is_some() {
                tracing::warn!(
                    "LAVANDE_OWNER_EMAIL/LAVANDE_OWNER_SUB sans LAVANDE_OIDC_* : OIDC reste désactivé"
                );
            }
            Ok(None)
        }
        (Some(issuer), Some(client_id), Some(client_secret)) => {
            if owner_email.is_none() && owner_sub.is_none() {
                return Err(
                    "LAVANDE_OWNER_EMAIL ou LAVANDE_OWNER_SUB est requis quand OIDC est activé : \
                     sans l'un des deux, tout compte Authentik ouvrirait le Webmail"
                        .to_string(),
                );
            }
            Ok(Some(OidcConfig {
                issuer: normalize_issuer(&issuer)?,
                client_id,
                client_secret,
                owner_email,
                owner_sub,
            }))
        }
        (issuer, client_id, client_secret) => {
            let mut missing = Vec::new();
            if issuer.is_none() {
                missing.push("LAVANDE_OIDC_ISSUER");
            }
            if client_id.is_none() {
                missing.push("LAVANDE_OIDC_CLIENT_ID");
            }
            if client_secret.is_none() {
                missing.push("LAVANDE_OIDC_CLIENT_SECRET");
            }
            Err(format!(
                "configuration OIDC incomplète : {} manquante(s) (ou retirez les variables \
                 LAVANDE_OIDC_* pour revenir au jeton du démon seul)",
                missing.join(", ")
            ))
        }
    }
}

/// Authentik publie un issuer par fournisseur terminé par `/`, que l'opérateur
/// écrit souvent sans. On le normalise une fois ici pour que la découverte
/// (`{issuer}.well-known/openid-configuration`) et la comparaison du claim `iss`
/// n'aient qu'une forme à connaître. HTTPS est exigé : l'issuer porte le code
/// d'autorisation et le `client_secret` sur le réseau.
fn normalize_issuer(issuer: &str) -> Result<String, String> {
    let trimmed = issuer.trim().trim_end_matches('/');
    if !trimmed.starts_with("https://") {
        return Err(format!(
            "LAVANDE_OIDC_ISSUER doit être une URL https (reçu « {issuer} »)"
        ));
    }
    Ok(format!("{trimmed}/"))
}

/// `LAVANDE_NTFY_URL` : absente, la valeur par défaut du CT 150 ; présente mais
/// vide, le push est coupé. La distinction compte, et `env_value` ne peut pas la
/// porter : il confond « absente » et « vide », et l'exploitant n'aurait alors
/// plus de moyen de couper le réveil sans reconstruire le binaire.
fn resolve_ntfy_url(value: Option<String>) -> Option<String> {
    match value.as_deref().map(str::trim) {
        Some("") => None,
        Some(url) => Some(url.to_string()),
        None => Some(DEFAULT_NTFY_URL.to_string()),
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
    use super::{
        resolve_data_dir, resolve_ntfy_url, resolve_oidc, resolve_webmail_dir, DEFAULT_NTFY_URL,
    };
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

    /// Une variable absente garde le ntfy du CT 150, une variable vide coupe le
    /// réveil : les deux cas doivent rester distincts.
    #[test]
    fn le_reveil_push_suit_la_variable_d_environnement() {
        assert_eq!(resolve_ntfy_url(None).as_deref(), Some(DEFAULT_NTFY_URL));
        assert!(resolve_ntfy_url(text("")).is_none());
        assert!(resolve_ntfy_url(text("   ")).is_none());
        assert_eq!(
            resolve_ntfy_url(text(" https://ntfy.exemple.fr ")).as_deref(),
            Some("https://ntfy.exemple.fr")
        );
    }

    #[test]
    fn sans_variable_oidc_le_mode_phase_1_reste_intact() {
        let oidc = resolve_oidc(None, None, None, None, None).expect("résolution");
        assert!(oidc.is_none());
    }

    #[test]
    fn des_variables_oidc_partielles_sont_une_erreur() {
        let error = resolve_oidc(
            text("https://auth.exemple.fr/application/o/lavande/"),
            text("client"),
            None,
            text("roman@mail.lanro.eu"),
            None,
        )
        .err()
        .expect("erreur attendue");
        assert!(error.contains("LAVANDE_OIDC_CLIENT_SECRET"), "{error}");
    }

    #[test]
    fn oidc_actif_exige_un_proprietaire() {
        let error = resolve_oidc(
            text("https://auth.exemple.fr/application/o/lavande/"),
            text("client"),
            text("secret"),
            None,
            None,
        )
        .err()
        .expect("erreur attendue");
        assert!(
            error.contains("LAVANDE_OWNER_EMAIL ou LAVANDE_OWNER_SUB"),
            "{error}"
        );
    }

    #[test]
    fn un_issuer_doit_etre_https_et_garde_son_slash() {
        let oidc = resolve_oidc(
            text("https://auth.exemple.fr/application/o/lavande"),
            text("client"),
            text("secret"),
            text("roman@mail.lanro.eu"),
            None,
        )
        .expect("résolution")
        .expect("oidc actif");
        assert_eq!(
            oidc.issuer,
            "https://auth.exemple.fr/application/o/lavande/"
        );
        assert_eq!(oidc.client_id, "client");
        assert_eq!(oidc.owner_email.as_deref(), Some("roman@mail.lanro.eu"));
        assert!(oidc.owner_sub.is_none());

        let error = resolve_oidc(
            text("http://auth.exemple.fr/"),
            text("client"),
            text("secret"),
            text("roman@mail.lanro.eu"),
            None,
        )
        .err()
        .expect("erreur attendue");
        assert!(error.contains("https"), "{error}");
    }

    #[test]
    fn un_proprietaire_par_sub_suffit() {
        let oidc = resolve_oidc(
            text("https://auth.exemple.fr/application/o/lavande/"),
            text("client"),
            text("secret"),
            None,
            text("abc123"),
        )
        .expect("résolution")
        .expect("oidc actif");
        assert_eq!(oidc.owner_sub.as_deref(), Some("abc123"));
        assert!(oidc.owner_email.is_none());
    }
}
