//! Types du moteur IA : miroir des types de `src/lib/summary.ts` et
//! `src/lib/analyse.ts`, sérialisés en camelCase comme eux pour que les clients
//! et le Webmail reçoivent exactement la forme qu'ils attendent.

use serde::{Deserialize, Serialize};

use lavande_mail::MailDecision;
use lavande_mail_api::decision::{CustomCategory, DecisionThresholds};

/// Fenêtre du résumé : plage de la journée, ou mails non lus des N derniers jours.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SummaryPeriodId {
    Morning,
    Midday,
    Evening,
    Rolling,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SummaryMode {
    #[default]
    Period,
    Rolling,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SummaryPeriod {
    pub id: SummaryPeriodId,
    pub label: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SummaryConfig {
    pub enabled: bool,
    /// Consentement explicite : analyser le contenu des mails avec le LLM.
    pub llm_consent: bool,
    pub mode: SummaryMode,
    /// Fenêtre du mode glissant, en jours.
    pub rolling_days: u32,
    pub morning_start: u32,
    pub midday_start: u32,
    pub evening_start: u32,
    /// Fenêtre du résumé du matin (heures).
    pub lookback_hours: f64,
}

/// `DEFAULT_SUMMARY` du front : mêmes valeurs, mêmes étiquettes.
pub const DEFAULT_SUMMARY: SummaryConfig = SummaryConfig {
    enabled: true,
    llm_consent: false,
    mode: SummaryMode::Period,
    rolling_days: 15,
    morning_start: 6,
    midday_start: 12,
    evening_start: 18,
    lookback_hours: 24.0,
};

impl Default for SummaryConfig {
    fn default() -> Self {
        DEFAULT_SUMMARY
    }
}

/// Boîte d'origine d'un mail, pour retrouver sa décision Système 1.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MailSource {
    pub account_id: String,
    pub folder_path: String,
    pub uid: u32,
}

/// Entrée minimale envoyée au moteur : aucune donnée sensible, pas de pièce jointe.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryMailInput {
    pub id: String,
    pub from: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    pub subject: String,
    pub snippet: String,
    pub timestamp: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source: Option<MailSource>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_auth_link: Option<bool>,
    /// Non lu à l'entrée : le mode glissant ne résume que ces mails.
    #[serde(default)]
    pub unread: bool,
    /// Destinataires `À:` bruts (pour distinguer mail direct, copie ou adresse générique).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    /// Destinataires `Cc:` bruts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cc: Option<String>,
    /// Adresse de la boîte qui a reçu le mail.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_email: Option<String>,
    /// Compte déclaré comme boîte partagée / adresse générique.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_mailbox: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryTask {
    pub title: String,
    pub due: String,
    pub from: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mail_id: Option<String>,
    /// Membre d'équipe à qui la tâche revient, quand le contexte fiable le dit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub assignee: Option<String>,
}

/// Renvoi cliquable vers un mail analysé, avec la raison de sa présence dans le groupe.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryRef {
    pub mail_id: String,
    pub reason: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub due: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryGroups {
    pub actions: Vec<SummaryRef>,
    pub infos: Vec<SummaryRef>,
    pub notifications: Vec<SummaryRef>,
}

/// Rendez-vous extrait d'un mail : jour ISO, heures HH:MM, lieu facultatif.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryEvent {
    pub title: String,
    pub date: String,
    pub start: String,
    pub end: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(default)]
    pub from: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mail_id: Option<String>,
}

/// Configuration dédiée aux suggestions issues des mails récents.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiTasksConfig {
    pub enabled: bool,
    /// Fenêtre analysée, en heures (1 à 168).
    pub window_hours: f64,
    /// Boîtes dont les mails ne produisent ni ne montrent aucune suggestion.
    pub excluded_accounts: Vec<String>,
    /// Extraire aussi les rendez-vous (suggestions d'agenda) des mêmes mails.
    pub events: bool,
}

/// `DEFAULT_AI_TASKS` du front.
pub const DEFAULT_AI_TASKS: AiTasksConfig = AiTasksConfig {
    enabled: true,
    window_hours: 48.0,
    excluded_accounts: Vec::new(),
    events: false,
};

impl Default for AiTasksConfig {
    fn default() -> Self {
        DEFAULT_AI_TASKS
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SummarySource {
    Hybrid,
    Llm,
    Decision,
    #[default]
    Fallback,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryResult {
    pub period: SummaryPeriod,
    /// Accroche d'une phrase : le détail est dans les groupes.
    pub headline: String,
    pub groups: SummaryGroups,
    pub tasks: Vec<SummaryTask>,
    pub mail_count: usize,
    pub generated_at: i64,
    pub source: SummarySource,
    /// Ids des mails analysés : l'affichage retrouve leurs pièces jointes sur le poste.
    pub mail_ids: Vec<String>,
}

/// Événement d'agenda, miroir de `CalendarEvent` du front (`src/lib/calendar.ts`).
/// Les analyses ne lisent que le jour, les heures et l'intitulé ; la liaison
/// CalDAV (écriture à la source) reste au front.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEvent {
    pub id: String,
    pub date: String,
    pub start: String,
    pub end: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_mail: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mail_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attendees: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calendar: Option<String>,
    /// Événement venu d'un calendrier relu à sa source : affiché, jamais édité ici.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external: Option<bool>,
    /// Règle de récurrence présente dans le fichier : l'occurrence n'est pas développée.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recurring: Option<bool>,
}

/// Extraction LLM déjà calculée pour un mail, réutilisée d'une passe à l'autre.
/// Le front la garde en IndexedDB, le serveur la rangera dans `server.db`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmExtraction {
    pub mail_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    pub content_hash: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_due: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary_processed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tasks: Option<Vec<SummaryTask>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tasks_processed: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub events: Option<Vec<SummaryEvent>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub events_processed: Option<bool>,
    pub updated_at: i64,
}

/// Réserve des extractions LLM : synchrone, comme `server.db` (SQLite) l'est.
/// Une implémentation en mémoire suffit aux tests, la Phase 4c la branche sur la
/// base du serveur.
pub trait LlmExtractionStore {
    fn get(&self, mail_key: &str) -> Option<LlmExtraction>;
    fn put_all(&self, entries: &[LlmExtraction]);
}

/// Options du pipeline hybride (Système 1 + Système 2), commune au résumé et aux
/// suggestions. `hybrid` absent ou faux : le LLM travaille seul.
#[derive(Default)]
pub struct SummaryHybridOptions<'a> {
    pub hybrid: bool,
    /// Le modèle de décision est configuré et à jour : sans décisions ni ce
    /// drapeau, les modes automatiques s'éteignent proprement.
    pub decision_ready: bool,
    pub decisions: &'a [MailDecision],
    pub thresholds: DecisionThresholds,
    pub custom_categories: &'a [CustomCategory],
    pub trusted_senders: &'a [String],
    pub trusted_domains: &'a [String],
    /// Réserve d'extractions déjà payées au modèle. `Send + Sync` : la route du
    /// serveur tient ce cache à travers un `await` (l'appel au modèle), et son
    /// exécuteur exige une tâche déplaçable entre fils.
    pub llm_cache: Option<&'a (dyn LlmExtractionStore + Send + Sync)>,
    pub force: bool,
    /// Résumé déterministe émis avant l'appel au modèle, pour un premier rendu.
    /// `Send + Sync` pour la même raison que `llm_cache` : la route tient les
    /// options à travers l'appel au modèle, sur une tâche déplaçable.
    pub on_partial: Option<&'a (dyn Fn(&SummaryResult) + Send + Sync)>,
}

/// Refus d'une sortie de modèle : les deux seules causes possibles.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ParseError {
    JsonMissing,
    JsonInvalid,
}

impl std::fmt::Display for ParseError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::JsonMissing => formatter.write_str("Réponse du modèle : JSON introuvable"),
            Self::JsonInvalid => formatter.write_str("Réponse du modèle : JSON invalide"),
        }
    }
}

impl std::error::Error for ParseError {}
