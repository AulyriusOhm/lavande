use std::io::Write;
use std::process::{Command, Stdio};
use tauri::{ipc::Channel, utils::config::BundleType, Manager, Webview};
use tauri_plugin_http::reqwest;
use tauri_plugin_updater::Update;

const HELPER: &str = "/usr/libexec/lavande-update-rpm";
const MAX_BYTES: usize = 256 * 1024 * 1024;

#[tauri::command]
pub async fn install_rpm_update(
    webview: Webview,
    rid: tauri::ResourceId,
    progress: Channel<Option<u8>>,
) -> Result<(), String> {
    if webview.label() != "main"
        || !matches!(tauri::utils::platform::bundle_type(), Some(BundleType::Rpm))
        || std::path::Path::new("/run/ostree-booted").exists()
    {
        return Err("Installation RPM indisponible sur ce système.".into());
    }
    let update = webview
        .resources_table()
        .get::<Update>(rid)
        .map_err(|_| "Mise à jour expirée. Relancez la vérification.")?;
    if update.download_url.scheme() != "https" || !update.download_url.path().ends_with(".rpm") {
        return Err("Le serveur ne propose pas de paquet RPM en HTTPS.".into());
    }
    let bytes = download(&update, &progress).await?;
    // Même vérification Minisign et version signée que le plugin, avant Polkit.
    update.verify(&bytes).map_err(|_| {
        "Signature de la mise à jour ou version signée invalide. Installation annulée."
    })?;
    if !bytes.starts_with(&[0xed, 0xab, 0xee, 0xdb]) {
        return Err("Le fichier téléchargé n’est pas un paquet RPM.".into());
    }
    let _ = progress.send(Some(100));
    tauri::async_runtime::spawn_blocking(move || install(bytes))
        .await
        .map_err(|_| "Installation RPM interrompue.")?
}

// Le téléchargement du plugin ne permet pas d’interrompre un flux trop volumineux.
async fn download(update: &Update, progress: &Channel<Option<u8>>) -> Result<Vec<u8>, String> {
    let network_error =
        |e: reqwest::Error| format!("Téléchargement du RPM impossible : {}", e.without_url());
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .timeout(std::time::Duration::from_secs(120))
        .build()
        .map_err(network_error)?
        .get(update.download_url.clone())
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(network_error)?;
    let total = response.content_length().filter(|&n| n > 0);
    let mut bytes = Vec::new();
    let mut last = Some(0);
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if chunk.len() > MAX_BYTES - bytes.len() {
            return Err("Le paquet RPM dépasse 256 Mio.".into());
        }
        bytes.extend_from_slice(&chunk);
        let percent = total.map(|n| (bytes.len() as u64 * 100 / n).min(99) as u8);
        if percent != last {
            let _ = progress.send(percent);
            last = percent;
        }
    }
    Ok(bytes)
}

fn install(bytes: Vec<u8>) -> Result<(), String> {
    let mut child = Command::new("/usr/bin/pkexec")
        .args(["--disable-internal-agent", HELPER])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .map_err(|_| {
            "Polkit (pkexec) est indisponible. Installez le paquet polkit ou utilisez l’AppImage."
        })?;
    // Un refus Polkit ferme aussi le tube : le statut prime sur l’erreur d’écriture.
    let sent = child.stdin.take().expect("stdin pipé").write_all(&bytes);
    drop(bytes);
    let status = child
        .wait()
        .map_err(|e| format!("Installation RPM interrompue : {e}"))?;
    if !status.success() {
        return Err(installation_error(status.code()).into());
    }
    sent.map_err(|_| "Transmission du paquet RPM interrompue.".into())
}

fn installation_error(code: Option<i32>) -> &'static str {
    match code {
        Some(126) => "Autorisation annulée. La mise à jour n’a pas été installée.",
        Some(127) => "Polkit a refusé l’autorisation. Vérifiez votre agent d’authentification.",
        Some(11) => "Système immuable : utilisez l’AppImage de Lavande.",
        Some(12) => "Clé publique Lavande absente ou invalide. Réinstallez le RPM officiel depuis lavande.lanro.eu.",
        Some(13) => "Impossible de préparer le RPM. Vérifiez l’espace libre dans /var/tmp.",
        Some(14) => "Signature RPM invalide ou non reconnue par la clé Lavande. Aucun paquet installé.",
        Some(15) => "Le RPM ne correspond pas à Lavande ou à l’architecture de cet ordinateur.",
        Some(16) => "Clé Lavande absente (NOKEY). L’import dans le trousseau RPM du système a échoué.",
        Some(17) => "Le système refuse la signature RPM. Vérifiez la clé Lavande (94AFC143FFA18D0C) et la politique de votre distribution.",
        Some(18) => "RPM a refusé l’installation après vérification de la signature. Vérifiez les dépendances, la version installée et les transactions en cours.",
        _ => "Impossible d’exécuter l’outil de mise à jour RPM de Lavande. Vérifiez l’installation du paquet officiel.",
    }
}
