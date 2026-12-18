//! État partagé de l'hôte serveur (complète `AppState` de `mail-api`).

use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use lavande_mail_api::state::AppState;

use crate::auth::Oidc;
use crate::db::ServerDb;

/// Fenêtres glissantes d'échecs, clé par adresse de client.
pub type FailureWindow = Mutex<HashMap<String, VecDeque<Instant>>>;

pub struct ServerState {
    pub mail: Arc<AppState>,
    pub db: Arc<ServerDb>,
    /// `None` si OIDC n'est pas configuré (accès par jeton du démon ou auth locale).
    pub oidc: Option<Oidc>,
    /// Base publique du service (`LAVANDE_MAIL_PUBLIC_URL`) : elle porte le
    /// `redirect_uri` OIDC et l'origine admise par la garde CSRF.
    pub public_url: String,
    /// Un bundle Webmail est installé : capacité annoncée par `/api/health`.
    pub webmail: bool,
    /// Base du ntfy qui porte les réveils push, `None` quand
    /// `LAVANDE_NTFY_URL` est vide : le répartiteur n'est alors pas lancé, et
    /// un topic enregistré reste sans effet.
    pub ntfy: Option<String>,
    /// Fenêtre glissante des échecs d'appairage (`POST /auth/pairing/redeem`)
    /// pour bloquer la force brute sur les codes à 6 caractères.
    pub pairing_failures: FailureWindow,
    /// Fenêtre glissante des échecs de connexion locale (`POST /auth/local/login`).
    pub local_login_failures: FailureWindow,
    /// Sérialise les rafraîchissements du cache d'agenda (`POST /api/calendar/refresh`
    /// et worker périodique) pour éviter les lectures concurrentes en double.
    pub calendar_refresh_lock: tokio::sync::Mutex<()>,
}

impl ServerState {
    /// `redirect_uri` déclaré chez Authentik. Il doit correspondre au caractère
    /// près (Authentik refuse toute autre valeur), d'où la construction à partir
    /// de la base publique plutôt que d'une seconde variable.
    pub fn redirect_uri(&self) -> String {
        format!("{}/auth/callback", self.public_url.trim_end_matches('/'))
    }
}

fn prune(attempts: &mut VecDeque<Instant>, now: Instant, window: Duration) {
    while attempts
        .front()
        .is_some_and(|at| now.duration_since(*at) >= window)
    {
        attempts.pop_front();
    }
}

/// Une clé au plafond d'échecs bloque ; un verrou empoisonné aussi (fail closed).
pub(crate) fn rate_limited(
    failures: &FailureWindow,
    key: &str,
    max: usize,
    window: Duration,
) -> bool {
    let Ok(mut map) = failures.lock() else {
        return true;
    };
    let now = Instant::now();
    let Some(attempts) = map.get_mut(key) else {
        return false;
    };
    prune(attempts, now, window);
    let limited = attempts.len() >= max;
    if attempts.is_empty() {
        map.remove(key);
    }
    limited
}

pub(crate) fn record_failure(failures: &FailureWindow, key: &str, window: Duration) {
    let Ok(mut map) = failures.lock() else {
        return;
    };
    let now = Instant::now();
    let attempts = map.entry(key.to_string()).or_default();
    prune(attempts, now, window);
    attempts.push_back(now);
}

pub(crate) fn clear_failures(failures: &FailureWindow, key: &str) {
    if let Ok(mut map) = failures.lock() {
        map.remove(key);
    }
}

#[cfg(test)]
mod tests {
    use super::{clear_failures, rate_limited, record_failure, FailureWindow};
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    #[test]
    fn un_plafond_par_cle_isole_les_clients() {
        let window: FailureWindow = Mutex::new(HashMap::new());
        let span = Duration::from_secs(60);
        for _ in 0..3 {
            record_failure(&window, "198.51.100.1", span);
        }
        assert!(rate_limited(&window, "198.51.100.1", 3, span));
        assert!(!rate_limited(&window, "198.51.100.2", 3, span));
        clear_failures(&window, "198.51.100.1");
        assert!(!rate_limited(&window, "198.51.100.1", 3, span));
    }

    #[test]
    fn un_verrou_empoisonne_bloque_par_prudence() {
        let window: Arc<FailureWindow> = Arc::new(Mutex::new(HashMap::new()));
        let poisoned = Arc::clone(&window);
        let _ = std::thread::spawn(move || {
            let _guard = poisoned.lock().expect("verrou");
            panic!("empoisonne la fenêtre");
        })
        .join();
        assert!(rate_limited(
            &window,
            "198.51.100.1",
            8,
            Duration::from_secs(300)
        ));
    }
}
