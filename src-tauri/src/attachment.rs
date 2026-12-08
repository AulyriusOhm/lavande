use base64::Engine;
use std::path::{Path, PathBuf};
use tauri::Manager;

/// Même plafond que la composition : le démon et le webview échangent les
/// octets en base64, donc en mémoire à la fois encodés et décodés.
const MAX_BYTES: usize = 25 * 1024 * 1024;

/// Le base64 porte 4 caractères pour 3 octets : plafonner la chaîne évite de
/// décoder 100 Mo avant de savoir qu'on les refuse.
const MAX_BASE64_LEN: usize = MAX_BYTES / 3 * 4 + 4;

const FALLBACK_NAME: &str = "piece-jointe";

/// Extensions qui ne s'ouvrent jamais directement : le double-clic les exécute
/// (ou lance un script) au lieu de les montrer.
const BLOCKED_EXTENSIONS: &[&str] = &[
    "exe", "bat", "cmd", "msi", "com", "scr", "pif", "hta", "cpl", "msc", "ps1", "psm1", "vbs",
    "vbe", "js", "jse", "wsf", "wsh", "sh", "bash", "zsh", "desktop", "appimage", "apk", "jar",
    "lnk", "url", "reg",
];

fn blocked_extension(name: &str) -> Option<String> {
    let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    BLOCKED_EXTENSIONS.contains(&ext.as_str()).then_some(ext)
}

fn decode_attachment(data_base64: &str) -> Result<Vec<u8>, String> {
    if data_base64.len() > MAX_BASE64_LEN {
        return Err("pièce jointe trop lourde : 25 Mo maximum".to_string());
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.trim())
        .map_err(|error| format!("octets de la pièce jointe illisibles : {error}"))?;
    if bytes.len() > MAX_BYTES {
        return Err("pièce jointe trop lourde : 25 Mo maximum".to_string());
    }
    Ok(bytes)
}

fn clean_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            'a'..='z' | 'A'..='Z' | '0'..='9' | '-' | '_' | '.' | ' ' | '(' | ')' => c,
            _ => '_',
        })
        .collect();
    let trimmed = cleaned.trim();
    let base = Path::new(trimmed).file_name().and_then(|n| n.to_str());
    match base {
        Some(name) if name.trim_matches('.').is_empty() => FALLBACK_NAME.to_string(),
        Some(name) => name.to_string(),
        None => FALLBACK_NAME.to_string(),
    }
}

fn free_path(dir: &Path, name: &str) -> PathBuf {
    let candidate = dir.join(name);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(name);
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(FALLBACK_NAME);
    let extension = path.extension().and_then(|s| s.to_str());
    for index in 1.. {
        let next = match extension {
            Some(extension) => format!("{stem} ({index}).{extension}"),
            None => format!("{stem} ({index})"),
        };
        let candidate = dir.join(next);
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!("un nom libre existe toujours")
}

/// Écrit une pièce jointe dans le dossier de téléchargements du poste.
///
/// La webview Tauri n'a pas de gestionnaire de téléchargement : une ancre
/// `download` n'écrit nulle part. Le front envoie donc les octets ici et
/// reçoit le chemin réel du fichier, seul moyen de l'annoncer puis de l'ouvrir.
#[tauri::command]
pub fn save_attachment(
    app: tauri::AppHandle,
    name: String,
    data_base64: String,
) -> Result<String, String> {
    let bytes = decode_attachment(&data_base64)?;
    let dir = app
        .path()
        .download_dir()
        .map_err(|error| format!("dossier de téléchargements introuvable : {error}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("dossier de téléchargements inutilisable : {error}"))?;
    let path = free_path(&dir, &clean_name(&name));
    std::fs::write(&path, bytes).map_err(|error| format!("enregistrement impossible : {error}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Écrit une archive de sauvegarde `.lavande` dans le dossier Téléchargements
/// en binaire brut (IPC Tauri v2 sans base64 ni plafond arbitraire de taille,
/// pour supporter des sauvegardes avec un gros cache de mails).
#[tauri::command]
pub fn save_backup_file(
    app: tauri::AppHandle,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes,
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("corps binaire attendu pour l'enregistrement de la sauvegarde".to_string())
        }
    };
    let raw_name = request
        .headers()
        .get("x-filename")
        .and_then(|value| value.to_str().ok())
        .unwrap_or("lavande-backup.lavande");
    let mut name = clean_name(raw_name);
    if !name.to_ascii_lowercase().ends_with(".lavande") {
        name.push_str(".lavande");
    }
    let dir = app
        .path()
        .download_dir()
        .map_err(|error| format!("dossier de téléchargements introuvable : {error}"))?;
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("dossier de téléchargements inutilisable : {error}"))?;
    let path = free_path(&dir, &name);
    std::fs::write(&path, bytes).map_err(|error| format!("enregistrement impossible : {error}"))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Ouvre une pièce jointe directement : elle est écrite dans un dossier
/// temporaire purgeable puis confiée à l'application par défaut du poste.
/// Les exécutables et scripts sont refusés : les ouvrir les lancerait.
#[tauri::command]
pub fn open_attachment_file(
    app: tauri::AppHandle,
    name: String,
    data_base64: String,
) -> Result<String, String> {
    let cleaned = clean_name(&name);
    if let Some(ext) = blocked_extension(&cleaned) {
        return Err(format!(
            "« .{ext} » ne s'ouvre pas directement : enregistre le fichier pour l'inspecter"
        ));
    }
    let bytes = decode_attachment(&data_base64)?;
    let dir = app
        .path()
        .temp_dir()
        .map_err(|error| format!("dossier temporaire introuvable : {error}"))?
        .join("lavande-attachments");
    std::fs::create_dir_all(&dir)
        .map_err(|error| format!("dossier temporaire inutilisable : {error}"))?;
    let path = free_path(&dir, &cleaned);
    std::fs::write(&path, bytes).map_err(|error| format!("enregistrement impossible : {error}"))?;
    open::that_detached(&path).map_err(|error| format!("ouverture impossible : {error}"))?;
    Ok(path.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::{blocked_extension, clean_name, decode_attachment, free_path, FALLBACK_NAME};
    use std::fs;

    #[test]
    fn refuse_les_extensions_executables() {
        for name in [
            "virus.exe",
            "script.SH",
            "installeur.Msi",
            "run.desktop",
            "app.AppImage",
            "paquet.apk",
            "lien.lnk",
            "macro.vbs",
            "code.js",
        ] {
            assert!(blocked_extension(name).is_some(), "{name}");
        }
        for name in [
            "facture.pdf",
            "photo.png",
            "note.txt",
            "archive.zip",
            "doc.docx",
            "feuille.html",
            "sans_extension",
        ] {
            assert!(blocked_extension(name).is_none(), "{name}");
        }
    }

    #[test]
    fn decode_borne_la_taille() {
        assert!(decode_attachment("").unwrap().is_empty());
        assert!(decode_attachment("aGVsbG8=").unwrap() == b"hello");
        assert!(decode_attachment("pas du base64 !!!").is_err());
        let trop = "A".repeat(super::MAX_BASE64_LEN + 1);
        assert!(decode_attachment(&trop).is_err());
    }

    #[test]
    fn garde_les_caracteres_surs() {
        assert_eq!(clean_name("facture mars (1).pdf"), "facture mars (1).pdf");
    }

    #[test]
    fn remplace_le_reste_et_desamorce_les_chemins() {
        assert_eq!(clean_name("../../etc/passwd"), ".._.._etc_passwd");
        assert_eq!(clean_name("a/b:c*d?.pdf"), "a_b_c_d_.pdf");
        assert_eq!(clean_name("\u{e9}t\u{e9}.pdf"), "_t_.pdf");
    }

    #[test]
    fn retombe_sur_un_nom_par_defaut() {
        assert_eq!(clean_name(""), FALLBACK_NAME);
        assert_eq!(clean_name(".."), FALLBACK_NAME);
        assert_eq!(clean_name("   "), FALLBACK_NAME);
    }

    #[test]
    fn n_ecrase_jamais_un_fichier_existant() {
        let dir = std::env::temp_dir().join(format!("lavande-pj-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let first = free_path(&dir, "note.txt");
        fs::write(&first, b"a").unwrap();
        let second = free_path(&dir, "note.txt");
        fs::write(&second, b"b").unwrap();
        let third = free_path(&dir, "note.txt");
        assert_eq!(first.file_name().unwrap(), "note.txt");
        assert_eq!(second.file_name().unwrap(), "note (1).txt");
        assert_eq!(third.file_name().unwrap(), "note (2).txt");
        let sans_extension = free_path(&dir, "lisezmoi");
        fs::write(&sans_extension, b"c").unwrap();
        assert_eq!(
            free_path(&dir, "lisezmoi").file_name().unwrap(),
            "lisezmoi (1)"
        );
        fs::remove_dir_all(&dir).unwrap();
    }
}
