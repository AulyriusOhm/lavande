//! Jeton d'accès du démon : aléatoire, persisté dans le répertoire de données
//! (0600). Tous les clients lisent le même fichier : proxy Vite, nginx, coquille
//! Tauri. La valeur n'est jamais journalisée.

use std::fs;
use std::io::{ErrorKind, Write};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use rand::RngCore;

use crate::error::ApiError;

pub const TOKEN_FILE: &str = "daemon-token";

/// Lit le jeton, ou le crée au premier lancement. Création exclusive : deux
/// démarrages concurrents (coquille + démon) aboutissent au même jeton.
///
/// `0o600` sur Unix ; sous Windows le fichier hérite des ACL du répertoire
/// parent, faute de durcissement explicite (chantier séparé).
pub fn load_or_create(data_dir: &Path) -> Result<String, ApiError> {
    let path = data_dir.join(TOKEN_FILE);
    if let Some(token) = read(&path)? {
        return Ok(token);
    }
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    let token = URL_SAFE_NO_PAD.encode(bytes);
    let mut suffix = [0u8; 8];
    rand::rngs::OsRng.fill_bytes(&mut suffix);
    let temp = data_dir.join(format!(
        ".{TOKEN_FILE}.{}.tmp",
        URL_SAFE_NO_PAD.encode(suffix)
    ));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options.open(&temp).map_err(|error| {
        ApiError::internal("auth", format!("création de {} : {error}", temp.display()))
    })?;
    let written = file
        .write_all(token.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);
    let outcome = match written {
        Err(error) => Err(ApiError::internal(
            "auth",
            format!("écriture de {} : {error}", temp.display()),
        )),
        Ok(()) => match fs::hard_link(&temp, &path) {
            Ok(()) => Ok(token),
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {
                read(&path)?.ok_or_else(|| {
                    ApiError::internal(
                        "auth",
                        format!("{} vient d'être créé mais est vide", path.display()),
                    )
                })
            }
            Err(error) => Err(ApiError::internal(
                "auth",
                format!("création de {} : {error}", path.display()),
            )),
        },
    };
    let _ = fs::remove_file(&temp);
    outcome
}

fn read(path: &Path) -> Result<Option<String>, ApiError> {
    match fs::read_to_string(path) {
        Ok(raw) => {
            let token = raw.trim();
            if token.is_empty() {
                Err(ApiError::internal(
                    "auth",
                    format!("{} est vide", path.display()),
                ))
            } else {
                Ok(Some(token.to_string()))
            }
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(ApiError::internal(
            "auth",
            format!("lecture de {} : {error}", path.display()),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn concurrent_starts_share_the_same_token() {
        let directory = tempfile::tempdir().expect("répertoire temporaire");
        let dir = directory.path().to_path_buf();
        let handles: Vec<_> = (0..8)
            .map(|_| {
                let dir = dir.clone();
                std::thread::spawn(move || load_or_create(&dir).expect("jeton"))
            })
            .collect();
        let tokens: Vec<String> = handles
            .into_iter()
            .map(|handle| handle.join().expect("thread"))
            .collect();
        assert!(!tokens[0].is_empty());
        assert!(tokens.iter().all(|token| token == &tokens[0]));
        assert_eq!(
            fs::read_to_string(dir.join(TOKEN_FILE))
                .expect("fichier")
                .trim(),
            tokens[0]
        );
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .expect("répertoire")
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn the_token_file_is_private() {
        use std::os::unix::fs::PermissionsExt;

        let directory = tempfile::tempdir().expect("répertoire temporaire");
        load_or_create(directory.path()).expect("jeton");
        let mode = fs::metadata(directory.path().join(TOKEN_FILE))
            .expect("métadonnées")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600);
    }

    #[test]
    fn an_existing_token_is_read_back() {
        let directory = tempfile::tempdir().expect("répertoire temporaire");
        let path = directory.path().join(TOKEN_FILE);
        fs::write(&path, "deja-la\n").expect("écriture");
        assert_eq!(
            load_or_create(directory.path()).expect("lecture"),
            "deja-la"
        );
    }
}
