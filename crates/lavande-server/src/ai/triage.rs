//! Système 1 (décisions locales) tel que `summary.ts` le consomme : index des
//! décisions, filtrage avant LLM et groupes déterministes du résumé. Sous-ensemble
//! fidèle de `src/lib/triage.ts` — le reste de ce module (affichage de liste,
//! dossiers suggérés, synchronisation) n'a pas de sens côté serveur.

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use regex::Regex;

use lavande_mail::MailDecision;
use lavande_mail_api::decision::{is_trusted_sender, DecisionThresholds};

use crate::ai::summary::{MAX_ACTIONS, MAX_INFOS, MAX_NOTIFICATIONS};
use crate::ai::types::{SummaryGroups, SummaryMailInput, SummaryRef};

/// Bornes de `src/lib/triage.ts` : mêmes plafonds que le résumé.
pub const MAX_RECENT_TRIAGE: usize = 40;

const ONE_DAY_MS: i64 = 24 * 3_600_000;

/// Catégories bruyantes : jamais transmises automatiquement au LLM, repliées dans
/// les notifications du résumé.
pub const NOISE_CATEGORIES: [&str; 12] = [
    "promo",
    "spam",
    "auth_totp",
    "dev_activity",
    "social_digest",
    "newsletter_digest",
    "survey_request",
    "finance_activity",
    "order_confirmation",
    "delivery_tracking",
    "account_notice",
    "invoice_receipt",
];

/// Tags qui portent la priorité par nature.
pub const PRIORITY_TAGS: [&str; 4] = [
    "login_alert",
    "messaging_notice",
    "system_alert",
    "calendar_invite",
];

/// Libellés FR courts des tags de la taxonomie, partagés entre liste, résumé et réglages.
pub fn tag_label(tag: &str) -> &'static str {
    match tag {
        "order_confirmation" => "Confirmation de commande",
        "login_alert" => "Alerte de sécurité",
        "delivery_tracking" => "Suivi de livraison",
        "account_notice" => "Info de compte",
        "dev_activity" => "Activité dev",
        "invoice_receipt" => "Facture / reçu",
        "social_digest" => "Notification de plateforme",
        "newsletter_digest" => "Newsletter",
        "messaging_notice" => "Message en attente",
        "system_alert" => "Alerte système",
        "survey_request" => "Enquête / avis",
        "finance_activity" => "Activité financière",
        "calendar_invite" => "Rendez-vous",
        "notification" => "Notification",
        _ => "",
    }
}

pub fn is_noise_category(category: &str) -> bool {
    NOISE_CATEGORIES.contains(&category)
}

pub fn is_prompt_injection(decision: &MailDecision, thresholds: &DecisionThresholds) -> bool {
    decision.security == "prompt_injection" && decision.security_conf >= thresholds.security
}

pub fn is_phishing(decision: &MailDecision, thresholds: &DecisionThresholds) -> bool {
    decision.security == "phishing" && decision.security_conf >= thresholds.security
}

/// Un mail d'une catégorie bruyante ou en prompt_injection n'est jamais envoyé
/// automatiquement au LLM Système 2.
pub fn is_blocked_from_auto_llm(decision: &MailDecision, thresholds: &DecisionThresholds) -> bool {
    is_noise_category(&decision.category) || is_prompt_injection(decision, thresholds)
}

/// Clé stable multi-appareils d'une décision : `accountId:folderPath:uid`.
pub fn decision_mail_key(account_id: &str, folder_path: &str, uid: u32) -> String {
    format!("{account_id}:{folder_path}:{uid}")
}

pub fn normalize_message_id(message_id: Option<&str>) -> String {
    message_id.unwrap_or_default().trim().to_lowercase()
}

/// Index des décisions, par clé puis par `messageId` : une décision plus récente
/// sur la même clé l'emporte, comme `indexDecisions`.
#[derive(Debug, Default)]
pub struct DecisionIndex {
    by_key: HashMap<String, MailDecision>,
    by_message_id: HashMap<String, MailDecision>,
}

impl DecisionIndex {
    pub fn from_decisions<I: IntoIterator<Item = MailDecision>>(decisions: I) -> Self {
        let mut index = Self::default();
        for decision in decisions {
            let key = decision_mail_key(&decision.account_id, &decision.folder_path, decision.uid);
            index.insert(&key, &decision);
            let message_id = normalize_message_id(decision.message_id.as_deref());
            if !message_id.is_empty() {
                index.insert_message_id(&message_id, &decision);
            }
        }
        index
    }

    fn insert(&mut self, key: &str, decision: &MailDecision) {
        match self.by_key.get(key) {
            Some(existing) if decision.decided_at < existing.decided_at => {}
            _ => {
                self.by_key.insert(key.to_string(), decision.clone());
            }
        }
    }

    fn insert_message_id(&mut self, message_id: &str, decision: &MailDecision) {
        match self.by_message_id.get(message_id) {
            Some(existing) if decision.decided_at < existing.decided_at => {}
            _ => {
                self.by_message_id
                    .insert(message_id.to_string(), decision.clone());
            }
        }
    }

    pub fn is_empty(&self) -> bool {
        self.by_key.is_empty() && self.by_message_id.is_empty()
    }
}

/// Décision d'un mail : par `accountId:folderPath:uid`, puis par `mail.id`, puis
/// par `messageId` normalisé.
pub fn triage_decision_for<'a>(
    mail: &SummaryMailInput,
    index: &'a DecisionIndex,
) -> Option<&'a MailDecision> {
    if let Some(source) = &mail.source {
        if let Some(hit) = index.by_key.get(&decision_mail_key(
            &source.account_id,
            &source.folder_path,
            source.uid,
        )) {
            return Some(hit);
        }
    }
    if let Some(hit) = index.by_key.get(&mail.id) {
        return Some(hit);
    }
    let message_id = normalize_message_id(mail.message_id.as_deref());
    if message_id.is_empty() {
        return None;
    }
    index.by_message_id.get(&message_id)
}

/// Une catégorie custom se stocke en `custom:<id>` ; l'id nu reste accepté.
fn custom_category_id(category: &str) -> &str {
    category.strip_prefix("custom:").unwrap_or(category)
}

/// Un expéditeur de confiance repasse en `safe` et sort du spam / de la pub.
pub fn apply_trust_rules(
    decision: &MailDecision,
    sender_email: Option<&str>,
    trusted_senders: &[String],
    trusted_domains: &[String],
) -> MailDecision {
    let trusted = sender_email
        .is_some_and(|email| is_trusted_sender(email, trusted_senders, trusted_domains));
    if !trusted {
        return decision.clone();
    }
    let category = if decision.category == "spam" || decision.category == "promo" {
        "important"
    } else {
        decision.category.as_str()
    };
    if decision.security == "safe" && decision.security_conf == 1.0 && category == decision.category
    {
        return decision.clone();
    }
    MailDecision {
        security: "safe".to_string(),
        security_conf: 1.0,
        category: category.to_string(),
        ..decision.clone()
    }
}

fn url_regex() -> &'static Regex {
    static URL: OnceLock<Regex> = OnceLock::new();
    URL.get_or_init(|| Regex::new(r#"(?i)https://[^\s"'<>()]+"#).expect("regex URL"))
}

fn unsubscribe_regex() -> &'static Regex {
    static UNSUBSCRIBE: OnceLock<Regex> = OnceLock::new();
    UNSUBSCRIBE.get_or_init(|| {
        Regex::new(r"(?i)unsubscribe|desinscri|désinscri|opt[-_]?out")
            .expect("regex désinscription")
    })
}

fn auth_hint_regex() -> &'static Regex {
    static HINT: OnceLock<Regex> = OnceLock::new();
    HINT.get_or_init(|| {
        Regex::new(
            r"(?i)verify|verif|confirm|activat|token|magic|login|auth|signin|signup|register|account|valider|connexion",
        )
        .expect("regex indice de lien")
    })
}

fn asset_extension_regex() -> &'static Regex {
    static ASSET: OnceLock<Regex> = OnceLock::new();
    ASSET.get_or_init(|| {
        Regex::new(r"(?i)\.(?:png|jpe?g|gif|svg|webp|ico|css|js)(?:\?|$)").expect("regex extension")
    })
}

/// Extrait un lien HTTPS de vérification / connexion, en excluant tout lien de
/// désinscription (`unsubscribe`).
pub fn extract_auth_link(text: &str) -> Option<String> {
    if text.is_empty() {
        return None;
    }
    let mut candidates: Vec<String> = Vec::new();
    for raw in url_regex().find_iter(text).map(|hit| hit.as_str()) {
        let cleaned = raw.replace("&amp;", "&");
        let cleaned =
            cleaned.trim_end_matches(['.', ',', ';', ':', '!', '?', ')', ']', '>', '\'', '"']);
        if !cleaned.to_lowercase().starts_with("https://") {
            continue;
        }
        if unsubscribe_regex().is_match(cleaned) {
            continue;
        }
        if !candidates.iter().any(|entry| entry == cleaned) {
            candidates.push(cleaned.to_string());
        }
    }
    if candidates.is_empty() {
        return None;
    }
    candidates
        .iter()
        .find(|url| !asset_extension_regex().is_match(url) && auth_hint_regex().is_match(url))
        .or_else(|| {
            candidates
                .iter()
                .find(|url| !asset_extension_regex().is_match(url))
        })
        .or_else(|| candidates.first())
        .cloned()
}

fn decision_timestamp_ms(mail: &SummaryMailInput, decision: &MailDecision) -> i64 {
    if mail.timestamp != 0 {
        return mail.timestamp;
    }
    if decision.decided_at > 1_000_000_000_000 {
        decision.decided_at
    } else {
        decision.decided_at * 1000
    }
}

/// Code de vérification récent : catégorie `auth_totp`, moins d'un jour, et un
/// code ou un lien de connexion à montrer.
fn is_recent_auth(mail: &SummaryMailInput, decision: &MailDecision, now_ms: i64) -> bool {
    if decision.category != "auth_totp" {
        return false;
    }
    if now_ms - decision_timestamp_ms(mail, decision) >= ONE_DAY_MS {
        return false;
    }
    let has_code = decision
        .totp_code
        .as_deref()
        .is_some_and(|code| !code.trim().is_empty());
    has_code || mail.has_auth_link == Some(true) || extract_auth_link(&mail.snippet).is_some()
}

/// Type de filtrage attendu du Système 1 avant l'appel au LLM.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LlmKind {
    Tasks,
    Events,
    Summary,
}

#[derive(Debug, Default)]
pub struct FilteredMails {
    pub kept: Vec<SummaryMailInput>,
    pub skipped_count: usize,
}

/// Mails qui méritent le LLM, triés par urgence décroissante pour le résumé.
pub fn filter_mails_for_llm(
    mails: &[SummaryMailInput],
    index: &DecisionIndex,
    thresholds: &DecisionThresholds,
    kind: LlmKind,
    custom_categories: &[lavande_mail_api::decision::CustomCategory],
    trusted_senders: &[String],
    trusted_domains: &[String],
) -> FilteredMails {
    let mut qualified: Vec<(SummaryMailInput, f64, usize)> = Vec::new();
    let mut skipped_count = 0;
    for (order, mail) in mails.iter().enumerate() {
        let decision = triage_decision_for(mail, index).map(|decision| {
            apply_trust_rules(
                decision,
                mail.email.as_deref(),
                trusted_senders,
                trusted_domains,
            )
        });
        let Some(decision) = decision else {
            skipped_count += 1;
            continue;
        };
        if is_blocked_from_auto_llm(&decision, thresholds) {
            skipped_count += 1;
            continue;
        }
        match kind {
            LlmKind::Tasks => {
                if decision.has_task >= thresholds.llm_escalate {
                    qualified.push((mail.clone(), decision.urgency, order));
                } else {
                    skipped_count += 1;
                }
                continue;
            }
            LlmKind::Events => {
                if decision.has_event >= thresholds.llm_escalate {
                    qualified.push((mail.clone(), decision.urgency, order));
                } else {
                    skipped_count += 1;
                }
                continue;
            }
            LlmKind::Summary => {}
        }
        let custom = custom_categories
            .iter()
            .find(|category| category.id == custom_category_id(&decision.category));
        let high_signal = decision.needs_reply >= thresholds.category
            || decision.urgency >= 1.5
            || decision.has_task >= thresholds.llm_escalate
            || decision.has_event >= thresholds.llm_escalate;
        if custom.is_some_and(|category| category.exclude_from_priority) && !high_signal {
            skipped_count += 1;
            continue;
        }
        if decision.category == "important"
            || decision.category == "info"
            || decision.category.starts_with("custom:")
            || high_signal
        {
            qualified.push((mail.clone(), decision.urgency, order));
        } else {
            skipped_count += 1;
        }
    }
    if kind == LlmKind::Summary {
        qualified.sort_by(|left, right| {
            right
                .1
                .partial_cmp(&left.1)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(left.2.cmp(&right.2))
        });
    }
    FilteredMails {
        kept: qualified.into_iter().map(|entry| entry.0).collect(),
        skipped_count,
    }
}

/// Raison courte et lisible en français, tirée des signaux Système 1.
pub fn reason_from_decision(decision: &MailDecision, thresholds: &DecisionThresholds) -> String {
    if is_phishing(decision, thresholds) {
        return "Hameçonnage détecté · Ne cliquez sur aucun lien".to_string();
    }
    if is_prompt_injection(decision, thresholds) {
        return "Alerte sécurité · injection détectée".to_string();
    }
    if decision.category == "auth_totp" {
        return match (
            decision.totp_code.as_deref(),
            decision.totp_service.as_deref(),
        ) {
            (Some(code), Some(service)) => format!("Code {service} : {code}"),
            (Some(code), None) => format!("Code de vérification : {code}"),
            (None, _) => "Code de vérification".to_string(),
        };
    }
    if decision.category == "promo" {
        return "Publicité / offre".to_string();
    }
    if decision.category == "spam" {
        return "Courrier indésirable".to_string();
    }
    let mut signals: Vec<String> = Vec::new();
    if decision.urgency >= 2.0 {
        signals.push("Urgent".to_string());
    }
    if decision.needs_reply >= thresholds.category {
        signals.push("Réponse attendue".to_string());
    }
    if decision.has_task >= thresholds.llm_escalate {
        signals.push("Tâche détectée".to_string());
    }
    if decision.has_event >= thresholds.llm_escalate {
        signals.push("Rendez-vous proposé".to_string());
    }
    if let Some(assignee) = decision.assignee.as_deref().map(str::trim) {
        let lowered = assignee.to_lowercase();
        if !assignee.is_empty() && lowered != "moi" && lowered != "aucun" {
            signals.push(format!("Assigné à {assignee}"));
        }
    }
    if !signals.is_empty() {
        return signals.into_iter().take(3).collect::<Vec<_>>().join(" · ");
    }
    if decision.category == "important" {
        return "Message prioritaire".to_string();
    }
    tag_label(&decision.category).to_string()
}

/// Groupes `{ actions, infos, notifications }` construits sans aucun appel LLM.
pub fn summary_groups_from_decisions(
    mails: &[SummaryMailInput],
    index: &DecisionIndex,
    thresholds: &DecisionThresholds,
    custom_categories: &[lavande_mail_api::decision::CustomCategory],
    trusted_senders: &[String],
    trusted_domains: &[String],
    now_ms: i64,
) -> SummaryGroups {
    let mut ordered: Vec<(usize, &SummaryMailInput, Option<MailDecision>)> = mails
        .iter()
        .enumerate()
        .map(|(order, mail)| {
            let decision = triage_decision_for(mail, index).map(|decision| {
                apply_trust_rules(
                    decision,
                    mail.email.as_deref(),
                    trusted_senders,
                    trusted_domains,
                )
            });
            (order, mail, decision)
        })
        .collect();
    ordered.sort_by(|left, right| {
        let urgency = |entry: &(usize, &SummaryMailInput, Option<MailDecision>)| {
            entry.2.as_ref().map_or(-1.0, |decision| decision.urgency)
        };
        urgency(right)
            .partial_cmp(&urgency(left))
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(left.0.cmp(&right.0))
    });

    let mut auth_actions: Vec<SummaryRef> = Vec::new();
    let mut suspect_actions: Vec<SummaryRef> = Vec::new();
    let mut normal_actions: Vec<SummaryRef> = Vec::new();
    let mut groups = SummaryGroups::default();
    let mut seen: HashSet<String> = HashSet::new();

    for (_, mail, decision) in ordered {
        if mail.id.is_empty() || !seen.insert(mail.id.clone()) {
            continue;
        }
        let Some(decision) = decision else {
            let reference = SummaryRef {
                mail_id: mail.id.clone(),
                reason: String::new(),
                due: None,
            };
            if is_automated(&format!("{} {}", mail.from, mail.subject)) {
                if groups.notifications.len() < MAX_NOTIFICATIONS {
                    groups.notifications.push(reference);
                }
            } else if groups.infos.len() < MAX_INFOS {
                groups.infos.push(reference);
            }
            continue;
        };
        let reference = SummaryRef {
            mail_id: mail.id.clone(),
            reason: reason_from_decision(&decision, thresholds),
            due: None,
        };
        if is_recent_auth(mail, &decision, now_ms) {
            auth_actions.push(reference);
            continue;
        }
        if is_phishing(&decision, thresholds) || is_prompt_injection(&decision, thresholds) {
            suspect_actions.push(reference);
            continue;
        }
        if is_noise_category(&decision.category) {
            if groups.notifications.len() < MAX_NOTIFICATIONS {
                groups.notifications.push(reference);
            }
            continue;
        }
        let custom = custom_categories
            .iter()
            .find(|category| category.id == custom_category_id(&decision.category));
        let is_action = decision.category == "important"
            || PRIORITY_TAGS.contains(&decision.category.as_str())
            || decision.needs_reply >= thresholds.category
            || decision.has_task >= thresholds.llm_escalate
            || decision.has_event >= thresholds.llm_escalate
            || decision.urgency >= 1.5;
        if custom.is_some_and(|category| category.exclude_from_priority) && !is_action {
            if groups.infos.len() < MAX_INFOS {
                groups.infos.push(reference);
            }
            continue;
        }
        if is_action {
            normal_actions.push(reference);
        } else if groups.infos.len() < MAX_INFOS {
            groups.infos.push(reference);
        }
    }
    groups.actions = auth_actions
        .into_iter()
        .chain(suspect_actions)
        .chain(normal_actions)
        .take(MAX_ACTIONS)
        .collect();
    groups
}

/// Expéditeur ou objet automatique : newsletter, alerte, accusé.
pub fn is_automated(text: &str) -> bool {
    static AUTOMATED: OnceLock<Regex> = OnceLock::new();
    AUTOMATED
        .get_or_init(|| {
            Regex::new(
                r"(?i)no-?reply|noreply|ne pas r[ée]pondre|notification|newsletter|lettre d'information|liste de diffusion|alerte|automatique",
            )
            .expect("regex expéditeur automatique")
        })
        .is_match(text)
}
