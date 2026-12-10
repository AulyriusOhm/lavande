//! État partagé de l'hôte serveur : le routeur de `mail-api` reste maître de
//! son propre `AppState`, et le serveur y ajoute ce qui n'existe qu'ici (base
//! `server.db`, client OIDC, base publique, présence du bundle Webmail).
//!
//! Séparer les deux plutôt que gonfler `AppState` garde `lavande-maild` et la
//! coquille Tauri sur un état qui ne connaît ni session ni Authentik.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Instant;

use lavande_mail_api::state::AppState;

use crate::auth::Oidc;
use crate::db::ServerDb;

pub struct ServerState {
    pub mail: Arc<AppState>,
    pub db: Arc<ServerDb>,
    /// `None` quand l'exploitant n'a pas configuré OIDC : l'API reste alors
    /// ouverte au seul jeton du démon (comportement Phase 1).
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
    pub pairing_failures: Mutex<VecDeque<Instant>>,
    /// Fenêtre glissante des échecs de connexion locale (`POST /auth/local/login`).
    pub local_login_failures: Mutex<VecDeque<Instant>>,
    /// Sérialise les rafraîchissements du cache d'agenda (`POST /api/calendar/refresh`
    /// et worker périodique) pour éviter les lectures concurrentes en double.
    pub calendar_refresh_lock: tokio::sync::Mutex<()>,
}

impl ServerState {
    /// `redirect_uri` déclaré chez Authentik. Il doit correspondre au caractère
    /// près (Authentik refuse toute autre valeur), d'où la construction à partir
    /// de la base publique plutôt que d'une seconde variable.
    pub fn redirect_uri(&self) -> String {
        format!("{}/auth/callback", self.public_url)
    }
}
