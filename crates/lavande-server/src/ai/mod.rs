//! Moteur IA du serveur : portage fidèle de `src/lib/summary.ts` et
//! `src/lib/analyse.ts` (Phase 4b). Les caches `localStorage` du front ne sont
//! pas portés — la Phase 4c rangera décisions et extractions dans `server.db` et
//! branchera ces fonctions sur des routes et des workers.
//!
//! Un seul point d'entrée vers le modèle, `chat_text` : la réponse est le JSON
//! OpenAI brut du démon, dont on ne garde que `choices[0].message.content` —
//! exactement le texte que les parseurs du front consomment.

pub mod analyse;
pub mod assist;
pub mod description;
pub mod summary;
pub mod triage;
pub mod types;

use std::sync::atomic::{AtomicU64, Ordering};

use serde_json::Value;

use lavande_mail_api::llm::{self, LlmChatRequest};
use lavande_mail_api::state::AppState;

pub use analyse::{
    agenda_lines, analyse_mail, compute_conflicts, free_slots, overlapping_events,
    parse_analyse_tasks, AnalyseConflict, AnalyseInput, AnalyseOptions, AnalyseResult,
    AnalyseSource, AnalyseTask, FreeSlot,
};
pub use assist::{compose_reply, compose_reply_prompt, ComposeInput, ComposeSections};
pub use description::{description_prompt, llm_description, DescriptionMailInput};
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

/// Jetons consommés par le modèle depuis le démarrage du processus. `chat_text`
/// est le seul point d'entrée LLM des fonctions de la Phase 4b : tout l'usage y
/// passe, et l'accumulation reste un effet de bord de l'appel — la signature
/// `Option<String>` des moteurs ne change pas.
static PROMPT_TOKENS: AtomicU64 = AtomicU64::new(0);
static COMPLETION_TOKENS: AtomicU64 = AtomicU64::new(0);

/// Usage cumulé d'un processus. Il n'a pas de sens au-delà : le serveur redémarre
/// rarement, et un compteur persistant (table `ai_stats`) viendra avec le tableau
/// de bord plutôt que d'inventer ici une reprise dont personne n'a besoin.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TokenUsage {
    pub prompt: u64,
    pub completion: u64,
}

pub fn token_usage() -> TokenUsage {
    TokenUsage {
        prompt: PROMPT_TOKENS.load(Ordering::Relaxed),
        completion: COMPLETION_TOKENS.load(Ordering::Relaxed),
    }
}

/// Compte les jetons d'une réponse OpenAI et rend ce que cette réponse a coûté.
/// `usage` est facultatif — un endpoint compatible peut l'omettre, et Copilot ne
/// le donne pas toujours : une réponse sans `usage` ne compte alors pour rien
/// plutôt que d'empêcher l'appel.
fn record_usage(response: &Value) -> TokenUsage {
    let tokens = |field: &str| {
        response
            .pointer(&format!("/usage/{field}"))
            .and_then(Value::as_u64)
            .unwrap_or(0)
    };
    let usage = TokenUsage {
        prompt: tokens("prompt_tokens"),
        completion: tokens("completion_tokens"),
    };
    if usage.prompt > 0 {
        PROMPT_TOKENS.fetch_add(usage.prompt, Ordering::Relaxed);
    }
    if usage.completion > 0 {
        COMPLETION_TOKENS.fetch_add(usage.completion, Ordering::Relaxed);
    }
    usage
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
    record_usage(&response);
    response
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .map(str::to_string)
        .ok_or_else(|| "réponse du modèle sans contenu texte".to_string())
}

#[cfg(test)]
mod tests {
    use super::{record_usage, token_usage, TokenUsage};
    use serde_json::json;

    /// Les compteurs sont ceux du processus : deux tests qui s'exécutent en
    /// parallèle ne peuvent y lire que des croissances, jamais une valeur exacte.
    /// C'est donc la réponse elle-même qui dit ce qu'elle a coûté, et le total qui
    /// doit avoir augmenté d'autant.
    #[test]
    fn l_usage_d_une_reponse_est_compte_et_accumule() {
        let before = token_usage();
        let usage =
            record_usage(&json!({ "usage": { "prompt_tokens": 31, "completion_tokens": 12 } }));
        assert_eq!(
            usage,
            TokenUsage {
                prompt: 31,
                completion: 12
            }
        );
        let after = token_usage();
        assert!(after.prompt >= before.prompt + 31);
        assert!(after.completion >= before.completion + 12);
    }

    /// Sans `usage`, rien n'est compté : un endpoint qui ne le renvoie pas ne doit
    /// ni faire échouer l'appel ni fausser les totaux.
    #[test]
    fn une_reponse_sans_usage_ne_compte_pour_rien() {
        assert_eq!(
            record_usage(&json!({ "choices": [{ "message": { "content": "OK" } }] })),
            TokenUsage::default()
        );
        assert_eq!(
            record_usage(&json!({ "usage": { "prompt_tokens": "beaucoup" } })),
            TokenUsage::default()
        );
    }
}
