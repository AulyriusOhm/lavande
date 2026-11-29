//! Moteur IA du serveur : portage fidèle de `src/lib/summary.ts` et
//! `src/lib/analyse.ts` (Phase 4b). Les caches `localStorage` du front ne sont
//! pas portés — la Phase 4c rangera décisions et extractions dans `server.db` et
//! branchera ces fonctions sur des routes et des workers.
//!
//! Un seul point d'entrée vers le modèle, `chat_text` : la réponse est le JSON
//! OpenAI brut du démon, dont on ne garde que `choices[0].message.content` —
//! exactement le texte que les parseurs du front consomment.

pub mod analyse;
pub mod summary;
pub mod triage;
pub mod types;

use serde_json::Value;

use lavande_mail_api::llm::{self, LlmChatRequest};
use lavande_mail_api::state::AppState;

pub use analyse::{
    agenda_lines, analyse_mail, compute_conflicts, free_slots, overlapping_events,
    parse_analyse_tasks, AnalyseConflict, AnalyseInput, AnalyseOptions, AnalyseResult,
    AnalyseSource, AnalyseTask, FreeSlot,
};
pub use summary::{
    build_event_prompt, build_prompt, build_task_prompt, current_period, decision_headline,
    fallback_summary, fingerprint, generate_summary, is_clock, is_iso_day, local_groups,
    mail_content_hash, mail_extraction_key, parse_event_output, parse_json_object,
    parse_summary_output, period_since, recent_mails, sanitize_json, sanitize_text, suggest_events,
    suggest_tasks, summary_scope, summary_signature, ParsedSummary, Prompt, ALL_ACCOUNTS,
};
pub use triage::{
    apply_trust_rules, decision_mail_key, filter_mails_for_llm, is_blocked_from_auto_llm,
    is_noise_category, is_phishing, is_prompt_injection, reason_from_decision,
    summary_groups_from_decisions, DecisionIndex, FilteredMails, LlmKind,
};
pub use types::{
    AiTasksConfig, CalendarEvent, LlmExtraction, LlmExtractionStore, MailSource, ParseError,
    SummaryConfig, SummaryEvent, SummaryGroups, SummaryHybridOptions, SummaryMailInput,
    SummaryMode, SummaryPeriod, SummaryPeriodId, SummaryRef, SummaryResult, SummarySource,
    SummaryTask, DEFAULT_AI_TASKS, DEFAULT_SUMMARY,
};

/// Horodatage courant en millisecondes, comme `Date.now()` du front.
pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Miroir de `llmReady` : un modèle choisi, et de quoi l'appeler — endpoint et
/// clé du serveur, ou compte Copilot connecté.
pub async fn llm_ready(state: &AppState) -> bool {
    let config = llm::load_config(state).await.unwrap_or_default();
    let has_api_key = llm::api_key(state).await.ok().flatten().is_some();
    let copilot_connected = state.copilot_tokens().await.ok().flatten().is_some();
    config.is_ready(has_api_key, copilot_connected)
}

/// Un aller-retour de chat et le texte de l'assistant. Toute panne devient une
/// erreur : les appelants retombent alors sur leur repli déterministe.
pub async fn chat_text(state: &AppState, system: &str, user: &str) -> Result<String, String> {
    let response = llm::chat(
        state,
        LlmChatRequest {
            system: Some(system.to_string()),
            user: Some(user.to_string()),
            ..LlmChatRequest::default()
        },
    )
    .await
    .map_err(|error| error.message().to_string())?;
    response
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "réponse du modèle sans contenu texte".to_string())
}
