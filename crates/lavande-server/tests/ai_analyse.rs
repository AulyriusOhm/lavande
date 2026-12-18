//! Fidélité du portage de `src/lib/analyse.ts` : chaque cas de
//! `src/lib/analyse.test.ts` rejoué contre le code Rust. Les cas de cache
//! `localStorage` ne sont pas portés (la Phase 4c range les analyses dans
//! `server.db`) et sont remplacés par la preuve qu'aucun cache n'existe ici.

mod common;

use chrono::{Duration, Local};
use lavande_mail::MailDecision;
use lavande_server::ai::{
    agenda_lines, analyse_mail, compute_conflicts, free_slots, parse_analyse_tasks, AnalyseInput,
    AnalyseOptions, AnalyseResult, AnalyseSource, CalendarEvent, SummaryEvent,
};
use serde_json::{json, Value};

use common::{decision, start_mock, state, state_with_llm, Reply};

/// Trois jours après aujourd'hui : l'agenda de `analyse.ts` couvre 14 jours.
fn day_offset(offset: i64) -> String {
    (Local::now() + Duration::days(offset))
        .format("%Y-%m-%d")
        .to_string()
}

fn day() -> String {
    day_offset(3)
}

fn calendar_event() -> CalendarEvent {
    CalendarEvent {
        id: "e1".to_string(),
        date: day(),
        start: "10:00".to_string(),
        end: "11:00".to_string(),
        title: "Point équipe".to_string(),
        ..CalendarEvent::default()
    }
}

fn proposed() -> SummaryEvent {
    SummaryEvent {
        title: "Point maquettes".to_string(),
        date: day(),
        start: "10:00".to_string(),
        end: "10:30".to_string(),
        location: None,
        from: "Camille".to_string(),
        mail_id: Some("m1".to_string()),
    }
}

fn extraction() -> Value {
    json!({
        "taches": [
            { "titre": "Envoyer le devis", "echeance": "2026-03-02", "de": "Camille", "mailId": "autre-mail", "assigne": "Stéphane" },
            { "titre": "", "echeance": "", "de": "Camille", "mailId": "m1", "assigne": "" },
        ],
        "evenements": [
            { "titre": "Point maquettes", "date": day(), "debut": "10:00", "fin": "10:30", "lieu": "Visio", "de": "Camille", "mailId": "m1" },
            { "titre": "Réunion ailleurs", "date": day(), "debut": "14:00", "fin": "15:00", "de": "Camille", "mailId": "autre-mail" },
        ],
    })
}

fn analyse_input() -> AnalyseInput {
    AnalyseInput {
        mail_id: "m1".to_string(),
        from: "Camille <camille@example.com>".to_string(),
        subject: "Point maquettes".to_string(),
        body: "On se voit jeudi 10 h pour valider la v3 ?".to_string(),
        conversation: String::new(),
    }
}

fn event_with(start: &str, end: &str, date: &str) -> CalendarEvent {
    CalendarEvent {
        start: start.to_string(),
        end: end.to_string(),
        date: date.to_string(),
        ..calendar_event()
    }
}

// --- extraction validée ---------------------------------------------------

#[test]
fn assainit_les_taches_et_force_le_mail_id() {
    let tasks = parse_analyse_tasks(&extraction().to_string(), "m1").expect("JSON");
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0].title, "Envoyer le devis");
    assert_eq!(tasks[0].due, "2026-03-02");
    assert_eq!(tasks[0].from, "Camille");
    assert_eq!(tasks[0].mail_id, "m1");
    assert_eq!(tasks[0].assignee.as_deref(), Some("Stéphane"));
}

#[test]
fn ignore_une_tache_sans_titre_et_un_mail_id_d_ailleurs() {
    let tasks = parse_analyse_tasks(&extraction().to_string(), "m1").expect("JSON");
    assert!(tasks.iter().all(|task| task.mail_id == "m1"));
    let titles: Vec<&str> = tasks.iter().map(|task| task.title.as_str()).collect();
    assert_eq!(titles, ["Envoyer le devis"]);
}

#[tokio::test]
async fn borne_l_extraction_a_huit_taches_et_huit_rendez_vous() {
    let taches: Vec<Value> = (0..20)
        .map(|index| json!({ "titre": format!("Tâche {index}"), "echeance": "aucune", "de": "Camille" }))
        .collect();
    let evenements: Vec<Value> = (0..20)
        .map(|index| {
            json!({
                "titre": format!("Rendez-vous {index}"),
                "date": day(),
                "debut": "10:00",
                "fin": "10:30",
            })
        })
        .collect();
    let reply = json!({ "taches": taches, "evenements": evenements }).to_string();
    let mock = start_mock(vec![Reply::Text(reply)]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    let result = analyse_mail(&state, &analyse_input(), &[], AnalyseOptions::default()).await;
    assert_eq!(result.tasks.len(), 8);
    assert_eq!(result.events.len(), 8);
}

#[tokio::test]
async fn retombe_en_local_sans_json_exploitable() {
    let mock = start_mock(vec![Reply::Text("je ne peux pas répondre".to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    let result = analyse_mail(&state, &analyse_input(), &[], AnalyseOptions::default()).await;
    assert_eq!(result.source, AnalyseSource::Local);
    assert!(result.tasks.is_empty());
    assert!(result.events.is_empty());
}

#[tokio::test]
async fn n_appelle_aucun_modele_sans_configuration() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state().await;
    let result = analyse_mail(&state, &analyse_input(), &[], AnalyseOptions::default()).await;
    assert_eq!(mock.call_count(), 0);
    assert_eq!(
        result,
        AnalyseResult {
            mail_id: "m1".to_string(),
            tasks: Vec::new(),
            events: Vec::new(),
            conflicts: Vec::new(),
            slots: Vec::new(),
            reply: None,
            prompt_injection_warning: None,
            generated_at: result.generated_at,
            source: AnalyseSource::Local,
        }
    );
}

// --- conflits déterministes ----------------------------------------------

#[test]
fn signale_un_chevauchement_reel() {
    let conflicts = compute_conflicts(
        &[SummaryEvent {
            start: "10:30".to_string(),
            end: "11:00".to_string(),
            ..proposed()
        }],
        &[calendar_event()],
    );
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].event.id, "e1");
    assert_eq!(conflicts[0].proposed.start, "10:30");
}

#[test]
fn ne_signale_rien_pour_jointif_autre_jour_ou_titre_voisin() {
    assert!(compute_conflicts(
        &[SummaryEvent {
            start: "11:00".to_string(),
            end: "11:30".to_string(),
            ..proposed()
        }],
        &[calendar_event()],
    )
    .is_empty());
    assert!(compute_conflicts(
        &[proposed()],
        &[CalendarEvent {
            date: day_offset(4),
            ..calendar_event()
        }],
    )
    .is_empty());
    assert!(compute_conflicts(
        &[SummaryEvent {
            start: "14:00".to_string(),
            end: "15:00".to_string(),
            ..proposed()
        }],
        &[calendar_event()],
    )
    .is_empty());
}

#[test]
fn donne_une_fin_au_rendez_vous_propose_sans_fin() {
    let conflicts = compute_conflicts(
        &[SummaryEvent {
            start: "10:30".to_string(),
            end: String::new(),
            ..proposed()
        }],
        &[calendar_event()],
    );
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].proposed.end, "11:30");
}

#[test]
fn donne_une_fin_a_l_evenement_d_agenda_sans_fin() {
    let conflicts = compute_conflicts(
        &[SummaryEvent {
            start: "10:30".to_string(),
            end: "11:00".to_string(),
            ..proposed()
        }],
        &[CalendarEvent {
            end: String::new(),
            ..calendar_event()
        }],
    );
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].event.end, "11:00");
}

#[test]
fn rend_toujours_le_meme_resultat() {
    let proposals = [
        proposed(),
        SummaryEvent {
            start: "10:45".to_string(),
            end: "11:15".to_string(),
            ..proposed()
        },
    ];
    let first = compute_conflicts(&proposals, &[calendar_event()]);
    let second = compute_conflicts(&proposals, &[calendar_event()]);
    assert_eq!(first, second);
    assert_eq!(first.len(), 2);
}

// --- créneaux libres ------------------------------------------------------

/// Un événement « journée entière » du cache n'a pas d'heure : il occupe
/// 00:00–23:59 et bloque donc conflits comme créneaux libres.
#[tokio::test]
async fn une_journee_entiere_au_cache_bloque_la_journee() {
    let (_dir, server) = common::server_state().await;
    let all_day = json!([{
        "uid": "conges",
        "title": "Congé",
        "date": day(),
        "start": null,
        "end": null,
        "all_day": true,
        "timezone": null,
        "location": null,
        "description": null,
        "recurring": false,
        "source": null,
    }]);
    server
        .db
        .upsert_agenda_source("perso", "Perso", "caldav", &all_day.to_string(), 1_000)
        .expect("cache d'agenda");
    let agenda = lavande_server::ai_api::agenda_events(&server).expect("agenda");
    let conflicts = compute_conflicts(&[proposed()], &agenda);
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].event.start, "00:00");
    assert_eq!(conflicts[0].event.end, "23:59");
    assert!(free_slots(&agenda, &day()).is_empty());
}

#[test]
fn journee_entiere_quand_l_agenda_est_vide() {
    assert_eq!(free_slots(&[], &day()).len(), 1);
    let slots = free_slots(&[], &day());
    assert_eq!(slots[0].start, "08:00");
    assert_eq!(slots[0].end, "19:00");
    assert_eq!(slots[0].date, day());
}

#[test]
fn retire_les_occupations_de_la_journee() {
    let slots = free_slots(&[calendar_event()], &day());
    assert_eq!(slots.len(), 2);
    assert_eq!(
        (slots[0].start.as_str(), slots[0].end.as_str()),
        ("08:00", "10:00")
    );
    assert_eq!(
        (slots[1].start.as_str(), slots[1].end.as_str()),
        ("11:00", "19:00")
    );
}

#[test]
fn ignore_les_trous_de_moins_de_30_minutes() {
    let events = [
        event_with("08:00", "10:00", &day()),
        event_with("10:20", "12:00", &day()),
        event_with("18:50", "19:00", &day()),
    ];
    let slots = free_slots(&events, &day());
    assert_eq!(slots.len(), 1);
    assert_eq!(
        (slots[0].start.as_str(), slots[0].end.as_str()),
        ("12:00", "18:50")
    );
}

#[test]
fn plafonne_a_quatre_creneaux() {
    let events: Vec<CalendarEvent> = ["09:00", "11:00", "13:00", "15:00", "17:00"]
        .iter()
        .enumerate()
        .map(|(index, start)| {
            let end = format!("{:02}:00", start[..2].parse::<u32>().unwrap() + 1);
            CalendarEvent {
                id: format!("e{index}"),
                ..event_with(start, &end, &day())
            }
        })
        .collect();
    let slots = free_slots(&events, &day());
    let spans: Vec<(&str, &str)> = slots
        .iter()
        .map(|slot| (slot.start.as_str(), slot.end.as_str()))
        .collect();
    assert_eq!(
        spans,
        [
            ("08:00", "09:00"),
            ("10:00", "11:00"),
            ("12:00", "13:00"),
            ("14:00", "15:00")
        ]
    );
}

#[test]
fn ignore_les_autres_jours() {
    let slots = free_slots(
        &[CalendarEvent {
            date: day_offset(5),
            ..calendar_event()
        }],
        &day(),
    );
    assert_eq!(slots.len(), 1);
    assert_eq!(
        (slots[0].start.as_str(), slots[0].end.as_str()),
        ("08:00", "19:00")
    );
}

// --- absence de cache -----------------------------------------------------

#[tokio::test]
async fn chaque_appel_relance_le_modele_sans_cache_local() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    let first = analyse_mail(&state, &analyse_input(), &[], AnalyseOptions::default()).await;
    let second = analyse_mail(&state, &analyse_input(), &[], AnalyseOptions::default()).await;
    assert_eq!(mock.call_count(), 2);
    assert_eq!(second.tasks, first.tasks);
    assert_eq!(second.events, first.events);
}

// --- brouillon de réponse -------------------------------------------------

#[tokio::test]
async fn ne_demande_de_reponse_qu_en_cas_de_conflit() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    let result = analyse_mail(
        &state,
        &analyse_input(),
        &[calendar_event()],
        AnalyseOptions::default(),
    )
    .await;
    assert_eq!(result.conflicts.len(), 1);
    assert_eq!(mock.call_count(), 2);
    assert_eq!(
        result.reply.as_deref(),
        Some(extraction().to_string().as_str())
    );
    let call = &mock.calls()[1];
    assert!(call.user.contains("<<<MAIL>>>"));
    assert!(call.user.contains("Point équipe"));
}

#[tokio::test]
async fn s_arrete_a_l_extraction_sans_conflit() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    let result = analyse_mail(
        &state,
        &analyse_input(),
        &[CalendarEvent {
            date: day_offset(9),
            ..calendar_event()
        }],
        AnalyseOptions::default(),
    )
    .await;
    assert!(result.conflicts.is_empty());
    assert_eq!(result.reply, None);
    assert_eq!(mock.call_count(), 1);
}

#[tokio::test]
async fn propose_les_creneaux_libres_du_jour_du_rendez_vous() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    let result = analyse_mail(
        &state,
        &analyse_input(),
        &[calendar_event()],
        AnalyseOptions::default(),
    )
    .await;
    let spans: Vec<(&str, &str)> = result
        .slots
        .iter()
        .map(|slot| (slot.start.as_str(), slot.end.as_str()))
        .collect();
    assert_eq!(spans, [("08:00", "10:00"), ("11:00", "19:00")]);
}

// --- contexte fiable ------------------------------------------------------

#[tokio::test]
async fn place_le_contexte_d_equipe_et_le_style_dans_le_prompt_systeme() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    let team = "CONTEXTE UTILISATEUR (fiable, fourni par l'utilisateur)\nIdentité : Roman";
    let style = "STYLE D'ÉCRITURE À IMITER (fiable) : tutoiement, phrases courtes";
    analyse_mail(
        &state,
        &analyse_input(),
        &[],
        AnalyseOptions {
            team: Some(team),
            style: Some(style),
            ..AnalyseOptions::default()
        },
    )
    .await;
    let call = &mock.calls()[0];
    assert!(call.system.contains(team));
    assert!(call.system.contains(style));
    assert!(call.user.contains("<<<MAIL>>>"));
    assert!(call.user.contains("<<<FIN_MAIL>>>"));
    assert!(call.user.contains("<<<CONVERSATION>>>"));
    assert!(call.user.contains("<<<AGENDA>>>"));
    assert!(!call.system.contains(&analyse_input().body));
}

#[tokio::test]
async fn n_ajoute_aucune_section_quand_le_contexte_est_vide() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    analyse_mail(&state, &analyse_input(), &[], AnalyseOptions::default()).await;
    let call = &mock.calls()[0];
    assert!(!call.system.contains("CONTEXTE UTILISATEUR"));
    assert!(!call.system.contains("STYLE D'ÉCRITURE"));
}

#[tokio::test]
async fn met_l_agenda_des_14_prochains_jours_sous_marqueurs() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    analyse_mail(
        &state,
        &analyse_input(),
        &[
            calendar_event(),
            CalendarEvent {
                id: "loin".to_string(),
                date: day_offset(40),
                title: "Point lointain".to_string(),
                ..calendar_event()
            },
        ],
        AnalyseOptions::default(),
    )
    .await;
    let call = &mock.calls()[0];
    assert!(call
        .user
        .contains(&format!("<<<AGENDA>>>\n{} 10:00-11:00 Point équipe", day())));
    assert!(!call.user.contains("Point lointain"));
}

// --- bouclier sécurité ----------------------------------------------------

#[tokio::test]
async fn reste_active_sur_une_pub_et_signale_une_injection() {
    let mock = start_mock(vec![Reply::Text(extraction().to_string())]).await;
    let (_dir, state) = state_with_llm(&mock).await;
    let mut sentinel: MailDecision = decision(1);
    sentinel.category = "promo".to_string();
    sentinel.category_conf = 0.95;
    sentinel.urgency = 0.2;
    sentinel.needs_reply = 0.0;
    sentinel.has_task = 0.0;
    sentinel.has_event = 0.0;
    sentinel.security = "prompt_injection".to_string();
    sentinel.security_conf = 0.92;
    sentinel.cleanup_score = 0.9;
    let result = analyse_mail(
        &state,
        &analyse_input(),
        &[],
        AnalyseOptions {
            decision: Some(&sentinel),
            ..AnalyseOptions::default()
        },
    )
    .await;
    assert_eq!(result.source, AnalyseSource::Llm);
    assert_eq!(result.prompt_injection_warning, Some(true));
    assert_eq!(result.tasks.len(), 1);
}

/// L'agenda n'expose que les 14 prochains jours, triés jour puis heure.
#[test]
fn agenda_trie_et_borne() {
    let lines = agenda_lines(
        &[
            calendar_event(),
            CalendarEvent {
                id: "tot".to_string(),
                start: "09:00".to_string(),
                end: "09:30".to_string(),
                title: "Point tôt".to_string(),
                ..calendar_event()
            },
            CalendarEvent {
                id: "loin".to_string(),
                date: day_offset(40),
                title: "Point lointain".to_string(),
                ..calendar_event()
            },
        ],
        lavande_server::ai::now_ms(),
    );
    assert_eq!(lines.len(), 2);
    assert_eq!(lines[0], format!("{} 09:00-09:30 Point tôt", day()));
    assert_eq!(lines[1], format!("{} 10:00-11:00 Point équipe", day()));
}
