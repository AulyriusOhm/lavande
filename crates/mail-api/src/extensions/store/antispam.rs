use std::sync::Mutex;
use std::time::SystemTime;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{bad, ApiError, AppState, Panel, Store, STORE_FILE};
use crate::decision::{DecisionConfig, RSPAMD_THRESHOLD_MAX, RSPAMD_THRESHOLD_MIN};
use crate::events::Event;
use crate::extensions::rspamd;

pub(super) const ID: &str = "rspamd";

#[derive(Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Settings {
    threshold: f64,
    move_to_spam: bool,
    phishing_alerts: bool,
    learn_on_move: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            threshold: 6.0,
            move_to_spam: false,
            phishing_alerts: true,
            learn_on_move: false,
        }
    }
}

impl Settings {
    fn validate(self) -> Result<Self, ApiError> {
        if !(RSPAMD_THRESHOLD_MIN..=RSPAMD_THRESHOLD_MAX).contains(&self.threshold) {
            return Err(bad("Le seuil anti-spam doit être compris entre 0 et 50."));
        }
        Ok(self)
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
enum Action {
    Settings {},
    Save { settings: Settings },
    Probe {},
}

pub(super) async fn handle(
    state: &AppState,
    store: &mut Store,
    input: Value,
) -> Result<Value, ApiError> {
    let action: Action =
        serde_json::from_value(input).map_err(|_| bad("Action anti-spam invalide."))?;
    match action {
        Action::Probe {} => Ok(json!(rspamd::probe(state).await?)),
        Action::Settings {} => Ok(json!(store.spam_settings().ok_or_else(super::changed)?)),
        Action::Save { settings } => {
            let item = store.installed.get_mut(ID).ok_or_else(super::changed)?;
            item.spam = Some(settings.validate()?);
            Ok(json!(settings))
        }
    }
}

impl Store {
    pub(super) fn spam_settings(&self) -> Option<Settings> {
        self.installed
            .get(ID)
            .filter(|item| item.entry.enabled)
            .map(|item| item.spam.unwrap_or_default())
    }
}

// Le widget peut ouvrir sa propre instance. Ne pas relire tous les paquets pour
// chaque message, mais revérifier la signature après chaque remplacement du fichier.
struct Cached {
    modified: SystemTime,
    size: u64,
    settings: Option<Settings>,
}

#[derive(Default)]
pub(crate) struct SpamPolicy(Mutex<Option<Cached>>);

impl SpamPolicy {
    fn read(state: &AppState) -> Result<Option<Settings>, ApiError> {
        let store = Store::load(state)?;
        let Some(settings) = store.spam_settings() else {
            return Ok(None);
        };
        let item = &store.installed[ID];
        store.check_source(&item.entry)?;
        if !matches!(item.verified()?.manifest.panel, Panel::Rspamd {}) {
            return Err(super::changed());
        }
        settings.validate().map(Some)
    }

    fn active(&self, state: &AppState) -> Option<Settings> {
        let mut cache = self.0.lock().ok()?;
        let meta = state.data_dir().join(STORE_FILE).metadata().ok()?;
        let modified = meta.modified().ok()?;
        let size = meta.len();
        if let Some(previous) = cache.as_ref() {
            if previous.modified == modified && previous.size == size {
                return previous.settings;
            }
        }
        let settings = Self::read(state).unwrap_or_else(|_| {
            tracing::warn!("Extension anti-spam invalide : analyse désactivée");
            None
        });
        *cache = Some(Cached {
            modified,
            size,
            settings,
        });
        settings
    }

    pub(crate) fn apply(&self, state: &AppState, config: &mut DecisionConfig) {
        config.rspamd_enabled = false;
        if let Some(settings) = self.active(state) {
            config.rspamd_enabled = true;
            config.rspamd_threshold = settings.threshold;
            config.rspamd_move_to_spam = settings.move_to_spam;
            config.rspamd_phishing_alerts = settings.phishing_alerts;
            config.rspamd_learn_on_move = settings.learn_on_move;
        }
    }

    pub(super) fn changed(&self, state: &AppState) {
        if let Ok(mut cache) = self.0.lock() {
            *cache = None;
        }
        state.events().publish(Event {
            kind: "decision-config-updated",
            account_id: String::new(),
            folder_path: String::new(),
            report: None,
            new_mails: Vec::new(),
        });
    }
}
