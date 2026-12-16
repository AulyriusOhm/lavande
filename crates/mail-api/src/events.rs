//! Veille IDLE et diffusion des changements au front (SSE).
//!
//! Chaque événement reçoit un numéro de séquence monotone et reste un moment
//! dans un anneau borné : un client qui se reconnecte avec `Last-Event-ID`
//! rejoue ce qu'il a manqué sans rouvrir de session, et l'anneau ne grandit
//! jamais (plan §7). Les flux sont aussi étiquetables : c'est par cette
//! étiquette qu'une révocation d'appareil ferme le sien (plan §5).

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_imap::extensions::idle::IdleResponse;
use futures::stream::{self, StreamExt};
use lavande_mail::config::{AccountConfig, FolderMapping};
use lavande_mail::error::MailError;
use lavande_mail::imap::{self, ImapSession, SyncReport};
use lavande_mail::model::{Folder, FolderRole};
use lavande_mail::store::Store;
use serde::Serialize;
use tokio::sync::{broadcast, watch};
use tokio::task::JoinHandle;

use crate::decision::{self, DecisionConfig};
use crate::dto::FolderReport;
use crate::error::ApiError;
use crate::state::AppState;
use crate::widget::WidgetMail;

const IDLE_WAIT: Duration = Duration::from_secs(540);
const RECONNECT_DELAY: Duration = Duration::from_secs(30);
const RECONNECT_DELAY_MAX: Duration = Duration::from_secs(900);

/// Progression du délai de reconnexion : doublement à chaque échec consécutif,
/// plafonné à 15 min. Une panne serveur ne doit pas se transformer en tempête de
/// reconnexions — chacune rouvre un TLS et redemande un jeton OAuth, ce que les
/// serveurs Microsoft finissent par limiter.
fn next_reconnect_delay(current: Duration) -> Duration {
    (current * 2).min(RECONNECT_DELAY_MAX)
}

/// Combien de mails un événement porte au plus : le front en fait une
/// notification chacun, au-delà d'une poignée de mails c'est du bruit.
const NOTICE_CAP: usize = 5;

/// Bornes du triage automatique à l'arrivée IMAP IDLE : le nombre de mails
/// analysés vient du réglage « mails récents analysés » de la config décision.
const IDLE_TRIAGE_CONCURRENCY: usize = 3;
const IDLE_TRIAGE_TIMEOUT: Duration = Duration::from_secs(8);
const IDLE_TRIAGE_BATCH_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Debug, Serialize)]
pub struct Event {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub account_id: String,
    pub folder_path: String,
    pub report: Option<FolderReport>,
    pub new_mails: Vec<WidgetMail>,
}

impl Event {
    /// Mutation de la liste des comptes : le front relit `/api/accounts` et rien
    /// d'autre, aucun dossier n'est concerné.
    pub fn accounts_updated(account_id: &str) -> Self {
        Self {
            kind: "accounts-updated",
            account_id: account_id.to_string(),
            folder_path: String::new(),
            report: None,
            new_mails: Vec::new(),
        }
    }

    /// Nom de la trame SSE. Le courrier et la révocation d'une autorisation
    /// voyagent sous « mail » : c'est le seul nom auquel le front actuel
    /// s'abonne, et son type reste dans le JSON. Tout autre type — comptes,
    /// planning, préférences — porte le sien, que les clients serveur écoutent
    /// nommément.
    pub fn sse_name(&self) -> &'static str {
        match self.kind {
            "folder-updated" | "account-reauth" => "mail",
            kind => kind,
        }
    }
}

/// Étiquette d'un flux SSE : présente dans les extensions de requête, elle
/// vaut l'identifiant de l'appareil qui ouvre le flux. Un flux sans étiquette
/// (Webmail, démon local) n'est fermable que par le client lui-même.
#[derive(Clone, Debug)]
pub struct StreamTag(pub String);

/// Combien d'événements restent disponibles au rejeu. 256 couvre largement une
/// coupure réseau de quelques minutes sans que l'anneau pèse autre chose que
/// des références à des `String` déjà en mémoire.
const RING_CAPACITY: usize = 256;

/// Les mails à notifier parmi les uid qui viennent d'arriver, du plus récent au
/// plus ancien. Un uid absent de la base est ignoré : l'aperçu d'un message
/// peut échouer sans que la synchro échoue.
pub fn new_mail_notices(
    store: &Store,
    account: &str,
    label: &str,
    folder: &str,
    uids: &[u32],
    cap: usize,
) -> Vec<WidgetMail> {
    new_mail_notices_with_config(store, account, label, folder, uids, cap, None)
}

/// Variante enrichie avec la configuration du modèle de décision pour calculer
/// `should_notify` et embarquer catégorie, urgence et code TOTP dans le SSE.
pub fn new_mail_notices_with_config(
    store: &Store,
    account: &str,
    label: &str,
    folder: &str,
    uids: &[u32],
    cap: usize,
    decision_config: Option<&DecisionConfig>,
) -> Vec<WidgetMail> {
    let default_config = DecisionConfig::default();
    let cfg = decision_config.unwrap_or(&default_config);
    let mut notices: Vec<WidgetMail> = uids
        .iter()
        .filter_map(|uid| store.get_message(account, folder, *uid).ok().flatten())
        .map(|message| {
            let decision = store
                .get_decision(account, folder, message.uid)
                .ok()
                .flatten()
                .map(|mut d| {
                    decision::neutralize_spam(cfg, &mut d);
                    d
                });
            let rspamd_spam = crate::rspamd::blocks_notification(cfg, &message);
            WidgetMail {
                id: format!("{account}:{folder}:{}", message.uid),
                account: account.to_string(),
                label: label.to_string(),
                subject: message.subject.clone(),
                from: match message.from.name.as_deref().map(str::trim) {
                    Some(name) if !name.is_empty() => name.to_string(),
                    _ => message.from.email.clone(),
                },
                date: message.date.map(|date| date.timestamp()),
                unread: message.flags.unread,
                message_id: message.message_id.clone(),
                category: decision.as_ref().map(|d| d.category.clone()),
                urgency: decision.as_ref().map(|d| d.urgency),
                totp_code: if rspamd_spam {
                    None
                } else {
                    decision.as_ref().and_then(|d| d.totp_code.clone())
                },
                totp_service: if rspamd_spam {
                    None
                } else {
                    decision.as_ref().and_then(|d| d.totp_service.clone())
                },
                should_notify: if rspamd_spam {
                    Some(false)
                } else {
                    decision.as_ref().map(|d| decision::should_notify(cfg, d))
                },
            }
        })
        .collect();
    notices.sort_by_key(|mail| std::cmp::Reverse(mail.date));
    notices.truncate(cap);
    notices
}

/// `true` quand le dossier alimente l'analyse IA du compte : la sélection
/// explicite quand elle existe, la réception (INBOX et dossiers personnels)
/// sinon. Un dossier à rôle connu (Envoyés, Corbeille, Spam, Archives) n'en
/// fait pas partie par défaut.
fn ai_covers(ai_folders: Option<&[String]>, folder: &Folder) -> bool {
    match ai_folders {
        Some(paths) => paths.iter().any(|path| path == &folder.path),
        None => matches!(folder.role, FolderRole::Inbox | FolderRole::Other),
    }
}

/// Trie en concurrence bornée (max 3 en parallèle, timeout strict) les
/// `recent_mail_count` derniers messages des dossiers de la sélection IA du
/// compte lorsque le modèle de décision est prêt. Un dossier hors sélection, une
/// sélection illisible, une erreur ou un timeout sont silencieux : la synchro et
/// le SSE ne bloquent jamais.
pub async fn triage_selection_uids(
    state: &Arc<AppState>,
    account_id: &str,
    folder_path: &str,
    uids: &[u32],
) {
    if uids.is_empty() {
        return;
    }
    let Ok(ai_folders) = state.ai_folders(account_id) else {
        return;
    };
    let Ok(Some(folder)) = state.store().get_folder(account_id, folder_path) else {
        return;
    };
    if !ai_covers(ai_folders.as_deref(), &folder) {
        return;
    }
    let Ok(config) = state.decision_config() else {
        return;
    };
    let has_key = state.decision_api_key().await.ok().flatten().is_some();
    if !config.is_ready(has_key) {
        return;
    }

    let messages: Vec<_> = uids
        .iter()
        .rev()
        .take(config.recent_mail_count)
        .filter_map(|uid| {
            state
                .store()
                .get_message(account_id, folder_path, *uid)
                .ok()
                .flatten()
        })
        .filter(|msg| !crate::rspamd::blocks_notification(&config, msg))
        .collect();
    if messages.is_empty() {
        return;
    }

    let batch = stream::iter(messages).for_each_concurrent(IDLE_TRIAGE_CONCURRENCY, |msg| {
        let state = Arc::clone(state);
        async move {
            match tokio::time::timeout(
                IDLE_TRIAGE_TIMEOUT,
                decision::triage_message_with_timeout(
                    &state,
                    &msg,
                    &[],
                    false,
                    IDLE_TRIAGE_TIMEOUT,
                ),
            )
            .await
            {
                Ok(Ok(_)) => {}
                Ok(Err(error)) => {
                    tracing::debug!(
                        account = %msg.account_id,
                        uid = msg.uid,
                        error = %error.message(),
                        "triage IDLE ignoré"
                    );
                }
                Err(_) => {
                    tracing::debug!(
                        account = %msg.account_id,
                        uid = msg.uid,
                        "triage IDLE expiré (timeout)"
                    );
                }
            }
        }
    });

    if tokio::time::timeout(IDLE_TRIAGE_BATCH_TIMEOUT, batch)
        .await
        .is_err()
    {
        tracing::debug!(account = %account_id, "lot de triage IDLE expiré");
    }
}

pub struct Events {
    /// Le numéro de séquence voyage avec l'événement : le client le renvoie en
    /// `Last-Event-ID` et n'a jamais à compter lui-même.
    sender: broadcast::Sender<(u64, Event)>,
    /// Dernier numéro attribué. Atomique plutôt que sous verrou : `publish`
    /// reste appelable depuis n'importe quel worker.
    seq: AtomicU64,
    /// Journal glissant des derniers événements, pour le rejeu.
    ring: Mutex<VecDeque<(u64, Event)>>,
    /// Un canal de fermeture par étiquette de flux : `close_tag` y écrit `true`
    /// et le flux se termine de lui-même.
    tags: Mutex<HashMap<String, watch::Sender<bool>>>,
    /// Une veille par compte, avec son handle : c'est lui qui permet d'arrêter
    /// le veilleur d'un compte supprimé, au lieu de le laisser reconnecter à
    /// vie sur des identifiants disparus.
    watched: Mutex<HashMap<String, JoinHandle<()>>>,
}

impl Default for Events {
    fn default() -> Self {
        let (sender, _) = broadcast::channel(64);
        Self {
            sender,
            seq: AtomicU64::new(0),
            ring: Mutex::new(VecDeque::with_capacity(RING_CAPACITY)),
            tags: Mutex::new(HashMap::new()),
            watched: Mutex::new(HashMap::new()),
        }
    }
}

impl Events {
    pub fn subscribe(&self) -> broadcast::Receiver<(u64, Event)> {
        self.sender.subscribe()
    }

    /// Abonnement étiqueté : rend aussi le canal de fermeture, que l'appelant
    /// surveille en parallèle du flux. Deux flux de la même étiquette partagent
    /// le même canal — révoquer un appareil doit tous les fermer.
    pub fn subscribe_tagged(
        &self,
        tag: &str,
    ) -> (broadcast::Receiver<(u64, Event)>, watch::Receiver<bool>) {
        let mut tags = self.tags.lock().unwrap_or_else(|error| error.into_inner());
        let cancel = tags
            .entry(tag.to_string())
            .or_insert_with(|| watch::channel(false).0)
            .subscribe();
        (self.sender.subscribe(), cancel)
    }

    /// Ferme les flux de cette étiquette **et** ceux qui viendraient après : le
    /// canal reste en place avec la valeur `true`. Le retirer laisserait une
    /// fenêtre — la garde valide le jeton, puis la révocation tombe, puis le
    /// flux s'abonne — où un appareil révoqué recréerait un canal neuf et
    /// garderait son flux ouvert jusqu'au redémarrage.
    pub fn close_tag(&self, tag: &str) {
        let tags = self.tags.lock().unwrap_or_else(|error| error.into_inner());
        if let Some(sender) = tags.get(tag) {
            // `send_replace` et non `send` : sans abonné vivant, `send` échoue
            // et laisserait la valeur à `false` — un flux qui s'abonne après
            // la révocation la verrait encore ouverte.
            sender.send_replace(true);
        }
    }

    pub(crate) fn current_seq(&self) -> u64 {
        self.seq.load(Ordering::SeqCst)
    }

    /// Événements postérieurs à `last_id`, du plus ancien au plus récent. Vide
    /// quand le client est à jour, ou quand sa coupure dépasse l'anneau : un
    /// rejeu partiel serait pire qu'aucun, le client resynchronise alors par
    /// l'API.
    pub fn replay_after(&self, last_id: u64) -> Vec<(u64, Event)> {
        let ring = self.ring.lock().unwrap_or_else(|error| error.into_inner());
        if ring
            .front()
            .is_some_and(|(seq, _)| *seq > last_id.saturating_add(1))
        {
            return Vec::new();
        }
        ring.iter()
            .filter(|(seq, _)| *seq > last_id)
            .cloned()
            .collect()
    }

    pub fn publish(&self, event: Event) {
        let seq = self.seq.fetch_add(1, Ordering::SeqCst) + 1;
        {
            let mut ring = self.ring.lock().unwrap_or_else(|error| error.into_inner());
            if ring.len() == RING_CAPACITY {
                ring.pop_front();
            }
            ring.push_back((seq, event.clone()));
        }
        let _ = self.sender.send((seq, event));
    }

    /// Réserve la veille d'un compte et démarre sa tâche sous le même verrou :
    /// deux ajouts simultanés du même compte ne peuvent pas lancer deux
    /// veilleurs concurrents sur la même boîte.
    fn claim(&self, account_id: &str, start: impl FnOnce() -> JoinHandle<()>) -> bool {
        let mut watched = self
            .watched
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if watched.contains_key(account_id) {
            return false;
        }
        watched.insert(account_id.to_string(), start());
        true
    }

    /// Retire la veille d'un compte et rend son handle : l'abort se fait hors du
    /// verrou, aucun autre appelant n'attend après une tâche qu'il ne contrôle
    /// pas.
    fn leave(&self, account_id: &str) -> Option<JoinHandle<()>> {
        let mut watched = self
            .watched
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        watched.remove(account_id)
    }
}

/// Démarre une veille par compte (une seule par compte) : IDLE sur INBOX, puis
/// synchro du dossier dès que le serveur signale du nouveau. Les comptes en
/// attente de reconnexion / nouveau mot de passe ne sont pas démarrés tant que
/// leurs identifiants n'ont pas été mis à jour.
pub async fn watch_all(state: &Arc<AppState>) {
    let Ok(stored) = state.stored_accounts() else {
        return;
    };
    for account in stored {
        if account.needs_reauth {
            tracing::debug!(account = %account.id, "veille IDLE en pause (authentification requise)");
            continue;
        }
        if let Ok(config) = state.account(&account.id).await {
            watch_account(state, config);
        }
    }
}

pub fn watch_account(state: &Arc<AppState>, config: AccountConfig) {
    let account = config.id.clone();
    let running = Arc::clone(state);
    let started = state.events().claim(&account, move || {
        tokio::spawn(async move {
            tracing::info!(account = %config.id, "veille IDLE démarrée");
            let mut reconnect_delay = RECONNECT_DELAY;
            loop {
                match watch_once(&running, &config, &mut reconnect_delay).await {
                    Ok(()) => reconnect_delay = RECONNECT_DELAY,
                    Err(error) if error.is_credential_rejected() => {
                        tracing::warn!(
                            account = %config.id,
                            error = %error,
                            "veille IDLE mise en pause : identifiants refusés"
                        );
                        // Libère l'emplacement du veilleur : la mise à jour du
                        // mot de passe ou la reconnexion OAuth le relancera.
                        let _ = running.events().leave(&config.id);
                        return;
                    }
                    Err(error) => {
                        tracing::debug!(
                            account = %config.id,
                            error = %error,
                            delay_s = reconnect_delay.as_secs(),
                            "veille interrompue"
                        );
                        tokio::time::sleep(reconnect_delay).await;
                        reconnect_delay = next_reconnect_delay(reconnect_delay);
                    }
                }
            }
        })
    });
    if !started {
        tracing::debug!(account = %account, "veille IDLE déjà en place");
    }
}

/// Arrête la veille d'un compte supprimé : sans cela son veilleur IDLE
/// reconnecterait indéfiniment sur des identifiants qui n'existent plus.
///
/// `abort` ne coupe qu'aux points d'await : les accès rusqlite sont synchrones
/// et un `spawn_blocking` déjà lancé va à son terme, donc aucune écriture n'est
/// interrompue au milieu.
pub fn unwatch(state: &AppState, account_id: &str) {
    let Some(handle) = state.events().leave(account_id) else {
        return;
    };
    handle.abort();
    tracing::info!(account = %account_id, "veille IDLE arrêtée");
}

async fn watch_once(
    state: &Arc<AppState>,
    config: &AccountConfig,
    reconnect_delay: &mut Duration,
) -> Result<(), MailError> {
    let mut session = match imap::connect_with(config, state.tls()).await {
        Ok(session) => session,
        Err(error) => {
            fail_connect(state, &config.id, &error).await;
            return Err(error);
        }
    };
    // Une connexion aboutit : le délai de reconnexion repart de sa base, et le
    // drapeau de reconnexion éventuel était périmé.
    *reconnect_delay = RECONNECT_DELAY;
    if let Err(error) = state.clear_reauth(&config.id).await {
        tracing::warn!(account = %config.id, error = %error, "état de reconnexion non effacé");
    }
    session
        .select("INBOX")
        .await
        .map_err(|error| MailError::Imap(error.to_string()))?;

    loop {
        let mut handle = session.idle();
        handle
            .init()
            .await
            .map_err(|error| MailError::Imap(error.to_string()))?;
        let outcome = {
            let (waiting, _stop) = handle.wait_with_timeout(IDLE_WAIT);
            waiting.await
        };
        let response = outcome.map_err(|error| MailError::Imap(error.to_string()))?;
        let session_back = handle
            .done()
            .await
            .map_err(|error| MailError::Imap(error.to_string()))?;
        session = session_back;

        match response {
            IdleResponse::NewData(_) => {
                if !sync_and_publish(state, config, &mut session, "INBOX").await {
                    return Err(MailError::Imap(
                        "session IDLE réinitialisée après lecture des aperçus".to_string(),
                    ));
                }
            }
            IdleResponse::Timeout => continue,
            IdleResponse::ManualInterrupt => return Ok(()),
        }
    }
}

/// Retourne `false` si la session a rencontré un défaut de lecture des aperçus
/// et doit être réouverte proprement avant le prochain `IDLE`.
async fn sync_and_publish(
    state: &Arc<AppState>,
    config: &AccountConfig,
    session: &mut ImapSession,
    folder_path: &str,
) -> bool {
    let mapping = FolderMapping::default();
    match imap::sync_folder(session, state.store(), &config.id, folder_path, &mapping).await {
        Ok(report) => {
            if !report_changed(&report) {
                tracing::debug!(
                    account = %config.id,
                    folder = folder_path,
                    "veille réveillée sans changement"
                );
                return true;
            }
            let healthy = if report.preview_uids.is_empty() {
                true
            } else {
                imap::fetch_previews_selected(
                    session,
                    state.store(),
                    &config.id,
                    folder_path,
                    &report.preview_uids,
                )
                .await
            };
            if healthy && !report.new_uids.is_empty() {
                crate::rspamd::score_new_uids_selected(
                    state,
                    config,
                    session,
                    folder_path,
                    &report.new_uids,
                )
                .await;
            }
            tracing::info!(
                account = %config.id,
                inserted = report.inserted,
                removed = report.removed,
                "nouveau courrier détecté"
            );
            triage_selection_uids(state, &config.id, folder_path, &report.preview_uids).await;
            crate::routes::mail::spawn_preload_recent_bodies(state, config, folder_path);
            let decision_config = state.decision_config().ok();
            let new_mails = new_mail_notices_with_config(
                state.store(),
                &config.id,
                &config.label,
                folder_path,
                &report.preview_uids,
                NOTICE_CAP,
                decision_config.as_ref(),
            );
            state.events().publish(Event {
                kind: "folder-updated",
                account_id: config.id.clone(),
                folder_path: folder_path.to_string(),
                report: Some(FolderReport::new(folder_path.to_string(), report)),
                new_mails,
            });
            healthy
        }
        Err(error) => {
            tracing::warn!(account = %config.id, error = %error, "synchro IDLE impossible");
            true
        }
    }
}

/// Signale au front que le serveur a refusé les identifiants (jeton OAuth
/// révoqué ou mot de passe rejeté) : le compte est marqué `needs_reauth` et la
/// veille se met en pause jusqu'à action de l'utilisateur pour ne jamais
/// marteler le serveur d'échecs de connexion.
async fn fail_connect(state: &Arc<AppState>, account_id: &str, error: &MailError) {
    if error.is_credential_rejected() {
        let marked = state.mark_reauth_required(account_id).await;
        if let Err(failure) = marked {
            tracing::warn!(
                account = %account_id,
                error = %failure,
                "état d'authentification non enregistré"
            );
        }
    }
}

/// Whether the reconciliation moved anything. The watcher wakes on every
/// unsolicited response — including the `\Deleted` and `EXPUNGE` of a delete the
/// front is already showing optimistically — and an event published for a no-op
/// resync is a full list refetch that serves the row back before it is dropped.
fn report_changed(report: &SyncReport) -> bool {
    report.inserted > 0
        || report.removed > 0
        || report.flags_updated > 0
        || report.uidvalidity_changed
}

/// Rôles à surveiller quand un compte arrive : l'INBOX d'abord, c'est ce que
/// l'UI affiche au démarrage.
pub fn watched_role() -> FolderRole {
    FolderRole::Inbox
}

/// Rythme de la synchro douce : l'IDLE pousse la réception, le reste des
/// dossiers se vérifie par `STATUS` sur ce battement (une seule session IMAP
/// par compte, sans rafale de logins).
const SOFT_SYNC_INTERVAL: Duration = Duration::from_secs(90);

/// Tous les N cycles de synchro douce (10 × 90 s = 15 min), une passe complète
/// réconcilie aussi les changements de drapeaux silencieux (ex. étoile).
const SOFT_FULL_RECONCILE_EVERY: u64 = 10;

/// Rythme des carnets CardDAV : un annuaire bouge au rythme des effectifs, pas
/// du courrier.
const CARDAV_INTERVAL: Duration = Duration::from_secs(6 * 60 * 60);

/// Ce qu'un cycle de synchro de fond a fait : les unités tentées et celles qui
/// ont échoué. Un échec n'est jamais réessayé avant le cycle suivant.
#[derive(Debug, Default, PartialEq, Eq)]
struct CycleReport {
    synced: usize,
    failed: usize,
}

/// Démarre les synchros de fond d'un hôte serveur : les dossiers que l'IDLE ne
/// couvre pas (vérification `STATUS` toutes les 90 s, passe complète toutes les
/// 15 min) et les carnets CardDAV toutes les 6 h. Une seule tâche pour les deux,
/// et la configuration des comptes est relue à chaque cycle : un compte supprimé
/// disparaît de lui-même, sans claim ni arrêt de tâche à propager.
pub fn spawn_periodic_sync(state: &Arc<AppState>) -> JoinHandle<()> {
    let running = Arc::clone(state);
    tokio::spawn(async move {
        // Le premier tick tombe tout de suite : au démarrage, les dossiers
        // hors réception sont encore vides et les carnets peuvent dater.
        let mut soft = tokio::time::interval(SOFT_SYNC_INTERVAL);
        let mut carddav = tokio::time::interval(CARDAV_INTERVAL);
        let mut tick_count: u64 = 0;
        loop {
            tokio::select! {
                _ = soft.tick() => {
                    let force_full = tick_count.is_multiple_of(SOFT_FULL_RECONCILE_EVERY);
                    tick_count = tick_count.wrapping_add(1);
                    let report = soft_sync_cycle(&running, force_full).await;
                    tracing::debug!(
                        folders = report.synced,
                        failures = report.failed,
                        force_full,
                        "synchro douce terminée"
                    );
                }
                _ = carddav.tick() => {
                    let report = carddav_sync(&running).await;
                    tracing::debug!(
                        books = report.synced,
                        failures = report.failed,
                        "synchro des carnets terminée"
                    );
                }
            }
        }
    })
}

/// Plafond de nouveaux messages importés par dossier et par passe de synchro
/// douce : un dossier géant (ex. 50 000+ alertes) se rattrape progressivement
/// sans affamer les autres dossiers ni les autres comptes.
const SOFT_SYNC_MAX_IMPORT_PER_FOLDER: usize = 2_000;

/// Démarre la synchro de fond des dossiers hors réception pour le démon local
/// (`lavande-maild` / app Tauri) : mêmes garde-fous anti-ban que côté serveur
/// (une seule session IMAP par compte, pré-contrôle `STATUS` léger).
pub fn spawn_background_folder_sync(state: &Arc<AppState>) -> JoinHandle<()> {
    let running = Arc::clone(state);
    tokio::spawn(async move {
        let mut soft = tokio::time::interval(SOFT_SYNC_INTERVAL);
        let mut tick_count: u64 = 0;
        loop {
            soft.tick().await;
            let force_full = tick_count.is_multiple_of(SOFT_FULL_RECONCILE_EVERY);
            tick_count = tick_count.wrapping_add(1);
            let report = soft_sync_cycle(&running, force_full).await;
            tracing::debug!(
                folders = report.synced,
                failures = report.failed,
                force_full,
                "synchro locale de fond terminée"
            );
        }
    })
}

/// Une passe de synchro douce complète (point d'entrée conservé pour les tests).
#[cfg_attr(not(test), allow(dead_code))]
async fn soft_sync(state: &Arc<AppState>) -> CycleReport {
    soft_sync_cycle(state, true).await
}

/// Une passe de synchro douce : **une seule** session IMAP par compte pour tous
/// ses dossiers hors réception (zéro rafale de logins). En mode léger
/// (`force_full == false`), un `STATUS` vérifie si le dossier a bougé avant de
/// lancer `SELECT + sync_folder`. Les comptes marqués `needs_reauth` sont
/// ignorés, et tout refus d'identifiants stoppe aussitôt le compte et sa veille
/// IDLE pour éviter tout ban serveur.
async fn soft_sync_cycle(state: &Arc<AppState>, force_full: bool) -> CycleReport {
    let mut cycle = CycleReport::default();
    let stored = match state.stored_accounts() {
        Ok(accounts) => accounts,
        Err(error) => {
            tracing::warn!(%error, "comptes illisibles pour la synchro douce");
            return cycle;
        }
    };
    let mapping = FolderMapping::default();
    for account in &stored {
        if account.needs_reauth {
            tracing::debug!(
                account = %account.id,
                "synchro douce ignorée (authentification requise)"
            );
            continue;
        }
        let folders = match soft_folders(state, &account.id) {
            Ok(folders) => folders,
            Err(error) => {
                cycle.failed += 1;
                tracing::warn!(
                    account = %account.id,
                    %error,
                    "dossiers de la synchro douce illisibles"
                );
                continue;
            }
        };
        if folders.is_empty() {
            continue;
        }
        let config = match state.account(&account.id).await {
            Ok(config) => config,
            Err(error) => {
                cycle.failed += 1;
                tracing::warn!(
                    account = %account.id,
                    %error,
                    "configuration illisible pour la synchro douce"
                );
                continue;
            }
        };
        let counts_by_folder: HashMap<String, (usize, usize)> = state
            .store()
            .folder_counts(&config.id)
            .unwrap_or_default()
            .into_iter()
            .map(|entry| (entry.path, (entry.total, entry.unread)))
            .collect();
        let mut session = match imap::connect_with(&config, state.tls()).await {
            Ok(session) => session,
            Err(error) => {
                cycle.failed += 1;
                fail_connect(state, &config.id, &error).await;
                if error.is_credential_rejected() {
                    unwatch(state, &config.id);
                }
                tracing::warn!(
                    account = %config.id,
                    error = %error,
                    "synchro douce : connexion impossible"
                );
                continue;
            }
        };
        imap::enable_condstore(&mut session).await;

        let mut pending_previews: Vec<(String, Vec<u32>)> = Vec::new();
        let mut pending_scoring: Vec<(String, Vec<u32>)> = Vec::new();
        let mut changed_reports: Vec<(String, SyncReport, bool)> = Vec::new();
        let mut preload_folders: Vec<String> = Vec::new();
        let mut session_healthy = true;

        for folder_path in folders {
            let had_synced_before = state
                .store()
                .get_folder(&config.id, &folder_path)
                .ok()
                .flatten()
                .is_some_and(|folder| folder.last_sync_at.is_some());

            if !force_full {
                let (local_total, local_unread) = counts_by_folder
                    .get(&folder_path)
                    .copied()
                    .unwrap_or((0, 0));
                match imap::folder_needs_sync(
                    &mut session,
                    state.store(),
                    &config.id,
                    &folder_path,
                    local_total,
                    local_unread,
                )
                .await
                {
                    Ok(false) => continue,
                    Ok(true) => {}
                    Err(error) => {
                        tracing::debug!(
                            account = %config.id,
                            folder = %folder_path,
                            %error,
                            "synchro douce : STATUS impossible, bascule sur sync_folder"
                        );
                    }
                }
            }

            match imap::sync_folder_bounded(
                &mut session,
                state.store(),
                &config.id,
                &folder_path,
                &mapping,
                SOFT_SYNC_MAX_IMPORT_PER_FOLDER,
            )
            .await
            {
                Ok(report) => {
                    cycle.synced += 1;
                    if !report.preview_uids.is_empty() {
                        pending_previews.push((folder_path.clone(), report.preview_uids.clone()));
                    }
                    if !report.new_uids.is_empty() {
                        pending_scoring.push((folder_path.clone(), report.new_uids.clone()));
                    }
                    if report_changed(&report) {
                        preload_folders.push(folder_path.clone());
                        changed_reports.push((folder_path.clone(), report, had_synced_before));
                    }
                }
                Err(error) => {
                    cycle.failed += 1;
                    tracing::warn!(
                        account = %config.id,
                        folder = %folder_path,
                        error = %error,
                        "synchro douce interrompue pour ce compte"
                    );
                    session_healthy = false;
                    break;
                }
            }
        }

        if session_healthy {
            for (folder_path, uids) in pending_previews {
                if let Err(error) = session.select(&folder_path).await {
                    tracing::debug!(
                        account = %config.id,
                        folder = %folder_path,
                        %error,
                        "synchro douce : dossier inaccessible pour aperçus"
                    );
                    session_healthy = false;
                    break;
                }
                if !imap::fetch_previews_selected(
                    &mut session,
                    state.store(),
                    &config.id,
                    &folder_path,
                    &uids,
                )
                .await
                {
                    session_healthy = false;
                    break;
                }
            }
        }

        if session_healthy {
            for (folder_path, uids) in pending_scoring {
                if let Err(error) = session.select(&folder_path).await {
                    tracing::debug!(
                        account = %config.id,
                        folder = %folder_path,
                        %error,
                        "synchro douce : dossier inaccessible pour scoring"
                    );
                    session_healthy = false;
                    break;
                }
                crate::rspamd::score_new_uids_selected(
                    state,
                    &config,
                    &mut session,
                    &folder_path,
                    &uids,
                )
                .await;
            }
        }

        if session_healthy {
            if let Err(error) = session.logout().await {
                tracing::debug!(account = %config.id, error = %error, "fermeture de la session de synchro douce");
            }
        }

        for (folder_path, report, had_synced_before) in changed_reports {
            if !report.preview_uids.is_empty() {
                triage_selection_uids(state, &config.id, &folder_path, &report.preview_uids).await;
            }
            publish_soft_sync(state, &config, &folder_path, report, had_synced_before);
        }

        if !preload_folders.is_empty() {
            crate::routes::mail::spawn_preload_account_bodies(state, &config, preload_folders);
        }
    }
    cycle
}

/// Dossiers de la synchro douce : la sélection du compte sans la réception, que
/// la veille IDLE couvre déjà. Sans sélection explicite, tous les dossiers
/// connus de la base.
fn soft_folders(state: &AppState, account_id: &str) -> Result<Vec<String>, ApiError> {
    let paths: Vec<String> = match state.sync_folders(account_id)? {
        Some(selected) => selected,
        None => state
            .store()
            .list_folders(account_id)?
            .into_iter()
            .map(|folder| folder.path)
            .collect(),
    };
    Ok(paths
        .into_iter()
        .filter(|path| !path.eq_ignore_ascii_case("INBOX"))
        .collect())
}

/// Indique si un dossier secondaire peut recevoir du courrier entrant (ex.
/// règle Sieve vers « Informatique ») et donc mériter une notification en cas
/// de nouvelle arrivée après sa première synchronisation.
fn is_incoming_folder(store: &Store, account_id: &str, folder_path: &str) -> bool {
    store
        .get_folder(account_id, folder_path)
        .ok()
        .flatten()
        .is_some_and(|folder| matches!(folder.role, FolderRole::Inbox | FolderRole::Other))
}

/// Annonce un dossier rafraîchi par la synchro douce : émet `folder-updated`
/// pour mettre l'UI à jour en direct, et joint `new_mails` uniquement pour les
/// dossiers entrants déjà synchronisés (afin d'éviter une tempête de
/// notifications à l'import initial).
fn publish_soft_sync(
    state: &Arc<AppState>,
    config: &AccountConfig,
    folder_path: &str,
    report: SyncReport,
    had_synced_before: bool,
) {
    if !report_changed(&report) {
        tracing::debug!(
            account = %config.id,
            folder = %folder_path,
            "synchro douce sans changement"
        );
        return;
    }
    tracing::info!(
        account = %config.id,
        folder = %folder_path,
        inserted = report.inserted,
        removed = report.removed,
        "dossier rafraîchi hors veille"
    );
    let new_mails = if had_synced_before
        && !report.preview_uids.is_empty()
        && is_incoming_folder(state.store(), &config.id, folder_path)
    {
        let decision_config = state.decision_config().ok();
        new_mail_notices_with_config(
            state.store(),
            &config.id,
            &config.label,
            folder_path,
            &report.preview_uids,
            NOTICE_CAP,
            decision_config.as_ref(),
        )
    } else {
        Vec::new()
    };
    state.events().publish(Event {
        kind: "folder-updated",
        account_id: config.id.clone(),
        folder_path: folder_path.to_string(),
        report: Some(FolderReport::new(folder_path, report)),
        new_mails,
    });
}

/// Une passe de synchro des carnets CardDAV. Un compte OAuth n'expose pas
/// d'annuaire joignable par mot de passe : il est sauté sans un mot, alors
/// qu'un carnet réellement injoignable laisse un avertissement.
async fn carddav_sync(state: &Arc<AppState>) -> CycleReport {
    let mut cycle = CycleReport::default();
    let stored = match state.stored_accounts() {
        Ok(accounts) => accounts,
        Err(error) => {
            tracing::warn!(%error, "comptes illisibles pour la synchro des carnets");
            return cycle;
        }
    };
    for account in &stored {
        if account.needs_reauth {
            tracing::debug!(
                account = %account.id,
                "carnet CardDAV ignoré (authentification requise)"
            );
            continue;
        }
        let Ok(config) = state.account(&account.id).await else {
            continue;
        };
        if !crate::routes::contacts::has_directory(&config) {
            tracing::debug!(account = %config.id, "compte sans carnet joignable par mot de passe");
            continue;
        }
        match crate::routes::contacts::sync_carddav(state, &config, None).await {
            Ok(synced) => {
                cycle.synced += 1;
                tracing::debug!(
                    account = %config.id,
                    contacts = synced.count,
                    skipped = synced.skipped,
                    "carnet CardDAV à jour"
                );
            }
            Err(error) => {
                cycle.failed += 1;
                tracing::warn!(
                    account = %config.id,
                    error = %error.message(),
                    "carnet CardDAV non synchronisé"
                );
            }
        }
    }
    cycle
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::{TimeZone, Utc};
    use lavande_mail::model::{Address, Flags, Folder, FolderRole, Message, PgpState};

    fn store() -> Store {
        let store = Store::open_in_memory().expect("ouverture");
        store.migrate().expect("migration");
        store
            .upsert_account("perso", "Perso", "roman@lavande.fr")
            .expect("compte");
        store
            .upsert_folder(&Folder {
                account_id: "perso".to_string(),
                path: "INBOX".to_string(),
                name: "INBOX".to_string(),
                role: FolderRole::Inbox,
                uidvalidity: 1,
                uidnext: 1,
                last_sync_at: None,
                modseq: None,
                delimiter: Some("/".to_string()),
            })
            .expect("boîte");
        store
    }

    fn message(uid: u32, subject: &str, name: Option<&str>, date: i64) -> Message {
        Message {
            account_id: "perso".to_string(),
            folder_path: "INBOX".to_string(),
            uid,
            uidvalidity: 1,
            thread_id: format!("t{uid}"),
            message_id: Some(format!("<m{uid}@x>")),
            in_reply_to: None,
            references: Vec::new(),
            from: Address {
                name: name.map(str::to_string),
                email: "marc@mail.fr".to_string(),
            },
            to: Vec::new(),
            cc: Vec::new(),
            subject: subject.to_string(),
            date: Some(Utc.timestamp_opt(date, 0).single().expect("horodatage")),
            flags: Flags {
                unread: true,
                starred: false,
                answered: false,
            },
            size: 10,
            pgp: PgpState::None,
            pgp_detail: None,
            preview: String::new(),
            body_text: None,
            body_html: None,
            spam_score: None,
            spam_action: None,
            spam_symbols: Vec::new(),
            attachments: Vec::new(),
        }
    }

    fn folder(path: &str, role: FolderRole) -> Folder {
        Folder {
            account_id: "perso".to_string(),
            path: path.to_string(),
            name: path.to_string(),
            role,
            uidvalidity: 1,
            uidnext: 1,
            last_sync_at: None,
            modseq: None,
            delimiter: Some("/".to_string()),
        }
    }

    /// La sélection par défaut est la réception : l'INBOX et les dossiers
    /// personnels, jamais un dossier à rôle connu.
    #[test]
    fn the_ai_selection_covers_the_reception_by_default() {
        assert!(ai_covers(None, &folder("INBOX", FolderRole::Inbox)));
        assert!(ai_covers(
            None,
            &folder("INBOX/Informatique", FolderRole::Other)
        ));
        assert!(ai_covers(None, &folder("Projets", FolderRole::Other)));
        assert!(!ai_covers(None, &folder("Sent", FolderRole::Sent)));
        assert!(!ai_covers(None, &folder("Archive", FolderRole::Archive)));
        assert!(!ai_covers(None, &folder("Trash", FolderRole::Trash)));
    }

    /// Une sélection explicite est la seule analysée, INBOX comprise : elle
    /// nomme des chemins, pas des rôles.
    #[test]
    fn an_explicit_ai_selection_is_the_only_one_analysed() {
        let selection = vec!["INBOX/Informatique".to_string()];
        assert!(ai_covers(
            Some(&selection),
            &folder("INBOX/Informatique", FolderRole::Other)
        ));
        assert!(!ai_covers(
            Some(&selection),
            &folder("INBOX", FolderRole::Inbox)
        ));
        assert!(!ai_covers(
            Some(&selection),
            &folder("Projets", FolderRole::Other)
        ));
    }

    /// Une sélection vide ne fait analyser aucun dossier, même l'INBOX.
    #[test]
    fn an_empty_ai_selection_analyses_nothing() {
        let selection: Vec<String> = Vec::new();
        assert!(!ai_covers(
            Some(&selection),
            &folder("INBOX", FolderRole::Inbox)
        ));
        assert!(!ai_covers(
            Some(&selection),
            &folder("INBOX/Informatique", FolderRole::Other)
        ));
    }

    #[test]
    fn the_reconnect_delay_doubles_then_caps() {
        let mut delay = RECONNECT_DELAY;
        let mut steps = Vec::new();
        for _ in 0..8 {
            steps.push(delay.as_secs());
            delay = next_reconnect_delay(delay);
        }
        assert_eq!(steps, vec![30, 60, 120, 240, 480, 900, 900, 900]);
    }

    #[test]
    fn a_resync_that_changed_nothing_publishes_nothing() {
        assert!(!report_changed(&SyncReport::default()));
        assert!(!report_changed(&SyncReport {
            uidnext: 1208,
            ..SyncReport::default()
        }));
    }

    #[test]
    fn a_resync_that_changed_anything_publishes() {
        let reports = [
            SyncReport {
                inserted: 1,
                ..SyncReport::default()
            },
            SyncReport {
                removed: 1,
                ..SyncReport::default()
            },
            SyncReport {
                flags_updated: 1,
                ..SyncReport::default()
            },
            SyncReport {
                uidvalidity_changed: true,
                ..SyncReport::default()
            },
        ];
        for report in reports {
            assert!(report_changed(&report), "{report:?}");
        }
    }

    #[test]
    fn notices_carry_the_fields_the_front_notifies() {
        let store = store();
        store
            .upsert_message(&message(7, "Planning", Some("Marc"), 1_731_000_000))
            .expect("mail");

        let notices = new_mail_notices(&store, "perso", "Perso", "INBOX", &[7], 5);

        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].id, "perso:INBOX:7");
        assert_eq!(notices[0].account, "perso");
        assert_eq!(notices[0].label, "Perso");
        assert_eq!(notices[0].from, "Marc");
        assert_eq!(notices[0].subject, "Planning");
        assert_eq!(notices[0].date, Some(1_731_000_000));
        assert!(notices[0].unread);
        assert_eq!(notices[0].message_id.as_deref(), Some("<m7@x>"));
    }

    #[test]
    fn from_falls_back_to_the_email() {
        let store = store();
        store
            .upsert_message(&message(7, "Sans nom", None, 1_731_000_000))
            .expect("mail");

        let notices = new_mail_notices(&store, "perso", "Perso", "INBOX", &[7], 5);

        assert_eq!(notices[0].from, "marc@mail.fr");
    }

    #[test]
    fn notices_are_newest_first_and_capped() {
        let store = store();
        for uid in 1..=4 {
            store
                .upsert_message(&message(
                    uid,
                    &format!("Sujet {uid}"),
                    Some("Marc"),
                    1_731_000_000 + i64::from(uid) * 60,
                ))
                .expect("mail");
        }

        let notices = new_mail_notices(&store, "perso", "Perso", "INBOX", &[1, 2, 3, 4], 2);

        let subjects: Vec<&str> = notices.iter().map(|mail| mail.subject.as_str()).collect();
        assert_eq!(subjects, vec!["Sujet 4", "Sujet 3"]);
    }

    #[test]
    fn unknown_uids_are_skipped() {
        let store = store();
        store
            .upsert_message(&message(7, "Connu", Some("Marc"), 1_731_000_000))
            .expect("mail");

        let notices = new_mail_notices(&store, "perso", "Perso", "INBOX", &[7, 8], 5);

        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0].subject, "Connu");
    }

    #[test]
    fn empty_uids_give_no_notice() {
        let store = store();
        assert!(new_mail_notices(&store, "perso", "Perso", "INBOX", &[], 5).is_empty());
    }

    #[test]
    fn notices_are_enriched_with_decisions_and_smart_should_notify() {
        use crate::decision::NotifFilterMode;
        use lavande_mail::store::MailDecision;
        use std::collections::HashMap;

        let store = store();
        store
            .upsert_message(&message(1, "Promo Flash", Some("Shop"), 1_731_000_060))
            .expect("promo");
        store
            .upsert_message(&message(2, "Code GitHub", Some("GitHub"), 1_731_000_120))
            .expect("totp");

        let promo_dec = MailDecision {
            account_id: "perso".into(),
            folder_path: "INBOX".into(),
            uid: 1,
            message_id: Some("<m1@x>".into()),
            content_hash: "h1".into(),
            schema_version: 1,
            model: "mammoth-1".into(),
            description: None,
            category: "promo".into(),
            category_conf: 0.96,
            category_probs: HashMap::new(),
            urgency: 0.2,
            needs_reply: 0.01,
            has_task: 0.0,
            has_event: 0.0,
            security: "safe".into(),
            security_conf: 0.99,
            cleanup_score: 0.95,
            assignee: None,
            assignee_conf: None,
            totp_code: None,
            totp_service: None,
            suggested_folder: None,
            suggested_folder_conf: None,
            decided_at: 1_731_000_065,
            source: "local".into(),
        };
        let mut totp_dec = promo_dec.clone();
        totp_dec.uid = 2;
        totp_dec.message_id = Some("<m2@x>".into());
        totp_dec.category = "auth_totp".into();
        totp_dec.urgency = 2.1;
        totp_dec.totp_code = Some("482917".into());
        totp_dec.totp_service = Some("GitHub".into());

        store.upsert_decision(&promo_dec).expect("upsert promo");
        store.upsert_decision(&totp_dec).expect("upsert totp");

        let cfg = DecisionConfig {
            notif_mode: NotifFilterMode::Smart,
            ..Default::default()
        };

        let notices =
            new_mail_notices_with_config(&store, "perso", "Perso", "INBOX", &[1, 2], 5, Some(&cfg));
        assert_eq!(notices.len(), 2);
        assert_eq!(notices[0].category.as_deref(), Some("auth_totp"));
        assert_eq!(notices[0].totp_code.as_deref(), Some("482917"));
        assert_eq!(notices[0].totp_service.as_deref(), Some("GitHub"));
        assert_eq!(notices[0].should_notify, Some(true));
        assert_eq!(notices[1].category.as_deref(), Some("promo"));
        assert_eq!(notices[1].should_notify, Some(false));
    }

    #[test]
    fn a_stored_spam_decision_reaches_the_widget_as_info_when_disabled() {
        use lavande_mail::store::MailDecision;
        use std::collections::HashMap;

        let store = store();
        store
            .upsert_message(&message(1, "Faux positif", Some("Banque"), 1_731_000_060))
            .expect("mail");
        let spam_dec = MailDecision {
            account_id: "perso".into(),
            folder_path: "INBOX".into(),
            uid: 1,
            message_id: Some("<m1@x>".into()),
            content_hash: "h1".into(),
            schema_version: 1,
            model: "mammoth-1".into(),
            description: None,
            category: "spam".into(),
            category_conf: 0.95,
            category_probs: HashMap::from([("spam".to_string(), 0.95)]),
            urgency: 0.2,
            needs_reply: 0.01,
            has_task: 0.0,
            has_event: 0.0,
            security: "safe".into(),
            security_conf: 0.99,
            cleanup_score: 0.95,
            assignee: None,
            assignee_conf: None,
            totp_code: None,
            totp_service: None,
            suggested_folder: None,
            suggested_folder_conf: None,
            decided_at: 1_731_000_065,
            source: "local".into(),
        };
        store.upsert_decision(&spam_dec).expect("upsert spam");

        let disabled = DecisionConfig::default();
        let notices = new_mail_notices_with_config(
            &store,
            "perso",
            "Perso",
            "INBOX",
            &[1],
            5,
            Some(&disabled),
        );
        assert_eq!(notices[0].category.as_deref(), Some("info"));

        let enabled = DecisionConfig {
            spam_enabled: true,
            ..Default::default()
        };
        let notices = new_mail_notices_with_config(
            &store,
            "perso",
            "Perso",
            "INBOX",
            &[1],
            5,
            Some(&enabled),
        );
        assert_eq!(notices[0].category.as_deref(), Some("spam"));
    }

    #[tokio::test]
    async fn triage_selection_uids_silently_survives_unreachable_model() {
        use crate::discovery::DiscoveryEndpoints;
        use crate::secrets::SecretBackend;
        use lavande_mail::config::{AuthConfig, Encryption, Endpoint};
        use lavande_mail::tls::TlsOptions;

        let dir = tempfile::tempdir().expect("tempdir");
        let state = Arc::new(
            AppState::open_with(
                dir.path(),
                TlsOptions::default(),
                DiscoveryEndpoints::default(),
                SecretBackend::File,
            )
            .await
            .expect("open"),
        );
        let endpoint = Endpoint {
            host: "imap.lavande.fr".to_string(),
            port: 993,
            encryption: Encryption::Tls,
        };
        let config = AccountConfig {
            id: "perso".to_string(),
            label: "Perso".to_string(),
            email: "roman@lavande.fr".to_string(),
            username: "roman@lavande.fr".to_string(),
            imap: endpoint.clone(),
            smtp: Endpoint {
                port: 465,
                ..endpoint
            },
            auth: AuthConfig::Password {
                password: "secret".to_string(),
            },
            synced_folders: None,
            ai_folders: None,
        };
        state
            .add_account(&config, &[folder("INBOX", FolderRole::Inbox)])
            .await
            .expect("compte");
        state
            .store()
            .upsert_message(&message(1, "Test", Some("Marc"), 1_731_000_000))
            .expect("msg");
        state
            .save_decision_config(&DecisionConfig {
                enabled: true,
                endpoint: "http://127.0.0.1:9/v1/systemone".into(),
                model: "mammoth-1".into(),
                auth_header: crate::decision::DecisionAuthHeader::None,
                ..Default::default()
            })
            .expect("save cfg");

        triage_selection_uids(&state, "perso", "INBOX", &[1]).await;
        assert!(state
            .store()
            .get_decision("perso", "INBOX", 1)
            .expect("query")
            .is_none());
    }

    fn published(kind: &'static str) -> Event {
        Event {
            kind,
            account_id: "perso".to_string(),
            folder_path: "INBOX".to_string(),
            report: None,
            new_mails: Vec::new(),
        }
    }

    /// Le client renvoie `Last-Event-ID` : la séquence doit donc être strictement
    /// croissante et commencer à 1.
    #[tokio::test]
    async fn events_carry_a_monotonic_sequence() {
        let events = Events::default();
        let mut receiver = events.subscribe();
        events.publish(published("mail"));
        events.publish(published("mail"));

        assert_eq!(receiver.recv().await.expect("premier").0, 1);
        assert_eq!(receiver.recv().await.expect("second").0, 2);
    }

    /// L'anneau est borné : un serveur qui tourne une semaine ne doit pas garder
    /// une semaine d'événements en mémoire.
    #[tokio::test]
    async fn the_replay_ring_is_bounded_and_keeps_the_newest() {
        let events = Events::default();
        for _ in 0..(RING_CAPACITY + 10) {
            events.publish(published("mail"));
        }
        let ring = events.ring.lock().expect("verrou");
        assert_eq!(ring.len(), RING_CAPACITY);
        assert_eq!(ring.front().expect("premier").0, 11);
        assert_eq!(ring.back().expect("dernier").0, RING_CAPACITY as u64 + 10);
    }

    #[tokio::test]
    async fn replay_after_returns_only_what_the_client_missed() {
        let events = Events::default();
        for _ in 0..5 {
            events.publish(published("mail"));
        }

        let seqs: Vec<u64> = events.replay_after(2).iter().map(|(seq, _)| *seq).collect();
        assert_eq!(seqs, vec![3, 4, 5]);
        assert!(
            events.replay_after(5).is_empty(),
            "un client à jour ne rejoue rien"
        );
    }

    /// La révocation passe par là : le flux doit se terminer de lui-même, sans
    /// que le client ait à retenter quoi que ce soit.
    #[tokio::test]
    async fn closing_a_tag_ends_its_streams() {
        let events = Events::default();
        let (_, mut cancel) = events.subscribe_tagged("dev-1");
        let (_, other) = events.subscribe_tagged("dev-2");
        assert!(!*cancel.borrow_and_update());

        events.close_tag("dev-1");

        cancel.changed().await.expect("fermeture signalée");
        assert!(*cancel.borrow_and_update());
        assert!(!other.has_changed().expect("canal ouvert"));
    }

    /// Deux flux d'un même appareil partagent leur canal : révoquer ferme les
    /// deux.
    #[tokio::test]
    async fn a_tag_is_shared_by_its_streams() {
        let events = Events::default();
        let (_, mut first) = events.subscribe_tagged("dev-1");
        let (_, mut second) = events.subscribe_tagged("dev-1");
        events.close_tag("dev-1");
        first.changed().await.expect("premier flux");
        second.changed().await.expect("second flux");
    }

    /// La course de la révocation : un flux qui s'abonne après `close_tag`
    /// (jeton validé une microseconde trop tôt) doit se fermer lui aussi. Le
    /// handler teste la valeur courante en tête de boucle : un abonné tardif
    /// voit `true` sans attendre de changement — `changed()`, lui, ne verrait
    /// jamais rien, la valeur étant déjà vue à la souscription.
    #[test]
    fn subscribing_after_close_ends_immediately() {
        let events = Events::default();
        events.subscribe_tagged("dev-1");
        events.close_tag("dev-1");
        let (_, late) = events.subscribe_tagged("dev-1");
        assert!(
            *late.borrow(),
            "le canal est déjà clos pour le nouvel abonné"
        );
    }

    /// Une coupure plus longue que l'anneau ne rend pas un rejeu partiel : le
    /// client croirait être à jour alors qu'il a manqué des événements.
    #[tokio::test]
    async fn a_gap_longer_than_the_ring_replays_nothing() {
        let events = Events::default();
        for _ in 0..(RING_CAPACITY + 10) {
            events.publish(published("mail"));
        }
        assert!(events.replay_after(1).is_empty(), "trou dans la séquence");
        let seqs: Vec<u64> = events
            .replay_after(200)
            .iter()
            .map(|(seq, _)| *seq)
            .collect();
        assert_eq!(seqs.first(), Some(&201));
        assert_eq!(seqs.len(), RING_CAPACITY + 10 - 200);
    }

    #[test]
    fn the_current_sequence_is_the_last_published() {
        let events = Events::default();
        assert_eq!(events.current_seq(), 0);
        events.publish(published("mail"));
        events.publish(published("mail"));
        assert_eq!(events.current_seq(), 2);
    }

    #[test]
    fn a_cursor_at_the_ceiling_replays_nothing() {
        let events = Events::default();
        events.publish(published("mail"));
        assert!(events.replay_after(u64::MAX).is_empty());
    }

    #[test]
    fn closing_an_unknown_tag_does_nothing() {
        let events = Events::default();
        events.close_tag("absent");
        assert!(events.tags.lock().expect("verrou").is_empty());
    }

    /// Une seule veille par compte, et son arrêt la termine vraiment : c'est ce
    /// qui empêche un compte supprimé de reconnecter indéfiniment.
    #[tokio::test]
    async fn a_watch_is_claimed_once_and_stopped_on_removal() {
        let events = Events::default();

        assert!(events.claim("perso", || tokio::spawn(std::future::pending::<()>())));
        assert!(
            !events.claim("perso", || tokio::spawn(std::future::pending::<()>())),
            "un second veilleur doit être refusé"
        );

        let handle = events.leave("perso").expect("veilleur enregistré");
        handle.abort();
        assert!(
            handle.await.expect_err("tâche annulée").is_cancelled(),
            "l'arrêt doit terminer la tâche"
        );
        assert!(events.leave("perso").is_none(), "plus rien à arrêter");

        assert!(
            events.claim("perso", || tokio::spawn(std::future::pending::<()>())),
            "un compte réajouté repart avec une veille"
        );
        events.leave("perso").expect("veilleur").abort();
    }

    /// Une mutation de compte porte son propre type de trame : c'est par lui
    /// qu'un client sait qu'il doit relire `/api/accounts`.
    #[tokio::test]
    async fn an_accounts_updated_event_names_the_account_it_touches() {
        let events = Events::default();
        let mut receiver = events.subscribe();

        events.publish(Event::accounts_updated("perso"));

        let (_, event) = receiver.recv().await.expect("événement");
        assert_eq!(event.kind, "accounts-updated");
        assert_eq!(event.sse_name(), "accounts-updated");
        assert_eq!(event.account_id, "perso");
        assert!(event.folder_path.is_empty());
        assert!(event.report.is_none());
        assert!(event.new_mails.is_empty());
    }

    /// Le front actuel n'écoute que la trame « mail » : le courrier et la
    /// révocation d'autorisation gardent ce nom, les types du plan serveur
    /// portent le leur.
    #[test]
    fn legacy_streams_keep_their_mail_frame_name() {
        assert_eq!(published("folder-updated").sse_name(), "mail");
        assert_eq!(published("account-reauth").sse_name(), "mail");
        assert_eq!(published("mail").sse_name(), "mail");
        assert_eq!(published("planning-updated").sse_name(), "planning-updated");
    }

    /// Un hôte serveur sans compte ne tente rien : le cycle rend un rapport
    /// vide, sans panique et sans événement.
    #[tokio::test]
    async fn a_cycle_over_an_empty_server_does_nothing() {
        let (_dir, state) = empty_state().await;
        let mut receiver = state.events().subscribe();

        assert_eq!(soft_sync(&state).await, CycleReport::default());
        assert_eq!(carddav_sync(&state).await, CycleReport::default());
        assert!(receiver.try_recv().is_err(), "un état vide ne publie rien");
    }

    /// La réception est déjà sous veille IDLE : la synchro douce ne la reprend
    /// pas, et sans sélection explicite elle prend tous les dossiers connus.
    #[tokio::test]
    async fn soft_folders_leave_the_inbox_to_the_watcher() {
        let (_dir, state) = empty_state().await;
        let config = test_account();
        state
            .add_account(
                &config,
                &[
                    folder("INBOX", FolderRole::Inbox),
                    folder("Archive", FolderRole::Archive),
                ],
            )
            .await
            .expect("compte");

        assert_eq!(
            soft_folders(&state, "perso").expect("dossiers"),
            vec!["Archive".to_string()]
        );
    }

    #[tokio::test]
    async fn soft_sync_notifies_incoming_secondary_folders_only_after_initial_sync() {
        let (_dir, state) = empty_state().await;
        let config = test_account();
        state
            .add_account(
                &config,
                &[
                    folder("INBOX", FolderRole::Inbox),
                    folder("Informatique", FolderRole::Other),
                    folder("Sent", FolderRole::Sent),
                ],
            )
            .await
            .expect("compte");

        assert!(is_incoming_folder(state.store(), "perso", "INBOX"));
        assert!(is_incoming_folder(state.store(), "perso", "Informatique"));
        assert!(!is_incoming_folder(state.store(), "perso", "Sent"));

        let mut msg = message(42, "Ticket serveur", Some("Marc"), 1_700_000_000);
        msg.folder_path = "Informatique".to_string();
        state.store().upsert_message(&msg).expect("message");

        let mut receiver = state.events().subscribe();
        let report = SyncReport {
            inserted: 1,
            preview_uids: vec![42],
            ..SyncReport::default()
        };

        // Import initial : aucune notification pour éviter une rafale sur un dossier déjà peuplé.
        publish_soft_sync(&state, &config, "Informatique", report.clone(), false);
        let (_, first) = receiver.try_recv().expect("événement initial");
        assert!(first.new_mails.is_empty());

        // Arrivée ultérieure dans un dossier entrant : notification jointe.
        publish_soft_sync(&state, &config, "Informatique", report.clone(), true);
        let (_, second) = receiver.try_recv().expect("événement arrivée");
        assert_eq!(second.new_mails.len(), 1);
        assert_eq!(second.new_mails[0].subject, "Ticket serveur");

        // Dossier Envoyés : jamais de notification même après import initial.
        publish_soft_sync(&state, &config, "Sent", report, true);
        let (_, sent_event) = receiver.try_recv().expect("événement sent");
        assert!(sent_event.new_mails.is_empty());
    }

    /// Un état de test sans compte, avec sa configuration à l'intérieur du
    /// répertoire temporaire renvoyé : il doit vivre aussi longtemps que lui.
    async fn empty_state() -> (tempfile::TempDir, Arc<AppState>) {
        use crate::discovery::DiscoveryEndpoints;
        use crate::secrets::SecretBackend;
        use lavande_mail::tls::TlsOptions;

        let dir = tempfile::tempdir().expect("tempdir");
        let state = AppState::open_with(
            dir.path(),
            TlsOptions::default(),
            DiscoveryEndpoints::default(),
            SecretBackend::File,
        )
        .await
        .expect("état");
        (dir, Arc::new(state))
    }

    /// Un compte en mot de passe, sans réseau : de quoi peupler la config et
    /// les dossiers d'un état de test.
    fn test_account() -> AccountConfig {
        use lavande_mail::config::{AuthConfig, Encryption, Endpoint};

        let endpoint = Endpoint {
            host: "imap.lavande.fr".to_string(),
            port: 993,
            encryption: Encryption::Tls,
        };
        AccountConfig {
            id: "perso".to_string(),
            label: "Perso".to_string(),
            email: "roman@lavande.fr".to_string(),
            username: "roman@lavande.fr".to_string(),
            imap: endpoint.clone(),
            smtp: Endpoint {
                port: 465,
                ..endpoint
            },
            auth: AuthConfig::Password {
                password: "secret".to_string(),
            },
            synced_folders: None,
            ai_folders: None,
        }
    }
}
