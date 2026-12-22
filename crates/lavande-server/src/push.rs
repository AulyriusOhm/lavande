//! Réveil push des appareils via ntfy : publie un ping sans contenu (`wake`) sur
//! le topic de chaque appareil inscrit, qui interroge ensuite `/api/widget/summary`.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};

use lavande_mail_api::events::Event;
use tokio::sync::broadcast;
use tokio::task::{JoinHandle, JoinSet};
use tokio::time::timeout;

use crate::state::ServerState;

/// Un topic est un aléa d'appareil, pas un nom lisible : trop court, il serait
/// deviné (ntfy est ouvert en LAN) ; trop long, il ne tiendrait plus dans une URL
/// ntfy. L'alphabet exclut tout ce qu'une URL devrait échapper.
pub const TOPIC_MIN: usize = 8;
pub const TOPIC_MAX: usize = 128;

/// Un ntfy muet ne doit pas retenir la boucle du répartiteur : au-delà, l'appareil
/// se réveillera par sa synchro périodique.
const PING_TIMEOUT: Duration = Duration::from_secs(5);

/// Deux secondes entre deux réveils d'un même appareil : une rafale de dix mails
/// ne doit pas produire dix réveils, alors que la lecture du résumé est la même.
const PING_COOLDOWN: Duration = Duration::from_secs(2);

/// Corps du ping : un mot, aucun contenu de mail. UnifiedPush ne transporte que
/// ce mot ; l'appareil va chercher le reste lui-même.
const PING_BODY: &str = "wake";

pub fn valid_topic(topic: &str) -> bool {
    (TOPIC_MIN..=TOPIC_MAX).contains(&topic.len())
        && topic
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// Répartiteur : il suit le flux interne des événements et réveille les appareils
/// inscrits. `None` quand `LAVANDE_NTFY_URL` est vide — aucun worker à lancer,
/// et `/api/server/devices/current/push` reste sans effet utile.
pub fn spawn_dispatcher(state: Arc<ServerState>) -> Option<JoinHandle<()>> {
    let base = state.ntfy.clone()?;
    Some(tokio::spawn(async move {
        let client = match reqwest::Client::builder().timeout(PING_TIMEOUT).build() {
            Ok(client) => client,
            Err(error) => {
                // Le serveur continue : le push est un confort, pas une
                // dépendance de l'API.
                tracing::error!(%error, "client HTTP du push impossible, réveil désactivé");
                return;
            }
        };
        let mut receiver = state.mail.events().subscribe();
        let mut last_ping: HashMap<String, Instant> = HashMap::new();
        loop {
            let event = match receiver.recv().await {
                Ok((_, event)) => event,
                // Un appareil plus lent que la file perd des réveils : celui du
                // mail suivant suffira, et sa synchro périodique rattrape.
                Err(broadcast::error::RecvError::Lagged(_)) => continue,
                Err(broadcast::error::RecvError::Closed) => break,
            };
            if !mail_arrival(&event)
                || !wake_worthy(&event)
                || crate::prefs::mail_disabled_accounts(&state).contains(&event.account_id)
            {
                continue;
            }
            let targets = match state.db.push_targets() {
                Ok(targets) => targets,
                Err(error) => {
                    tracing::warn!(%error, "appareils à réveiller illisibles");
                    continue;
                }
            };
            let mut pings = JoinSet::new();
            for (device, topic) in targets {
                if let Some(previous) = last_ping.get(&device) {
                    if previous.elapsed() < PING_COOLDOWN {
                        continue;
                    }
                }
                last_ping.insert(device.clone(), Instant::now());
                let client = client.clone();
                let base = base.clone();
                pings.spawn(async move {
                    let result = ping(&client, &base, &topic).await;
                    (device, result)
                });
            }
            let drained = timeout(PING_TIMEOUT, async {
                while let Some(joined) = pings.join_next().await {
                    match joined {
                        Ok((device, Err(error))) => {
                            tracing::warn!(device = %device, %error, "réveil push non délivré");
                        }
                        Ok((_, Ok(()))) => {}
                        Err(error) => tracing::warn!(%error, "réveil push interrompu"),
                    }
                }
            })
            .await;
            if drained.is_err() {
                tracing::warn!("réveils push abandonnés : délai global dépassé");
            }
        }
    }))
}

/// Événements signalant une arrivée de courrier (partagé avec les workers IA).
pub(crate) fn mail_arrival(event: &Event) -> bool {
    matches!(event.kind, "mail" | "folder-updated")
}

/// Le mail qui vient d'arriver justifie-t-il un réveil ? Un mail sans décision
/// de triage (modèle désactivé ou indisponible) reste notifiable, comme sur le
/// widget ; seul un refus explicite (`Some(false)`) coupe le réveil, sauf si
/// un code TOTP est présent.
fn wake_worthy(event: &Event) -> bool {
    event
        .new_mails
        .iter()
        .any(|mail| mail.should_notify != Some(false) || mail.totp_code.is_some())
}

/// Émet un ping. L'URL n'apparaît dans aucune erreur : le topic *est* la
/// capacité d'un appareil, et une ligne de journal recopiée la divulguerait.
async fn ping(client: &reqwest::Client, base: &str, topic: &str) -> Result<(), String> {
    let url = format!("{}/{topic}", base.trim_end_matches('/'));
    let response = client
        .post(&url)
        .body(PING_BODY)
        .send()
        .await
        .map_err(|error| format!("ping vers ntfy : {}", error.without_url()))?;
    if !response.status().is_success() {
        // Pas de rejeu : un ntfy en panne rattrapera au mail suivant.
        return Err(format!("ntfy a répondu {}", response.status()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{mail_arrival, valid_topic, wake_worthy, TOPIC_MAX, TOPIC_MIN};
    use lavande_mail_api::events::Event;
    use lavande_mail_api::widget::WidgetMail;

    fn event(kind: &'static str, should_notify: Option<bool>, totp: Option<&str>) -> Event {
        Event {
            kind,
            account_id: "perso".to_string(),
            folder_path: "INBOX".to_string(),
            report: None,
            new_mails: vec![WidgetMail {
                id: "perso:INBOX:42".to_string(),
                account: "perso".to_string(),
                label: "Perso".to_string(),
                subject: "Devis".to_string(),
                from: "Marc".to_string(),
                date: None,
                unread: true,
                message_id: None,
                category: None,
                urgency: None,
                totp_code: totp.map(str::to_string),
                totp_service: None,
                should_notify,
            }],
        }
    }

    /// Seuls le courrier arrive réveille : une mutation de planification ou de
    /// préférences ne doit pas sonner sur le téléphone.
    #[test]
    fn seul_le_courrier_declenche_un_reveil() {
        assert!(mail_arrival(&event("mail", Some(false), None)));
        assert!(mail_arrival(&event("folder-updated", Some(false), None)));
        assert!(!mail_arrival(&event("planning-updated", Some(true), None)));
        assert!(!mail_arrival(&event("prefs-updated", None, None)));
    }

    /// Le réveil suit la décision du triage (et passe sans triage actif), et un code TOTP passe toujours.
    #[test]
    fn un_mail_notifiable_ou_porteur_de_totp_reveille() {
        assert!(wake_worthy(&event("mail", Some(true), None)));
        assert!(wake_worthy(&event("mail", Some(false), Some("123456"))));
        assert!(!wake_worthy(&event("mail", Some(false), None)));
        assert!(wake_worthy(&event("mail", None, None)));
    }

    #[test]
    fn un_topic_d_appareil_est_un_alea_alphanumerique() {
        assert!(valid_topic("lavande_7fK3-x9Q"));
        assert!(valid_topic(&"a".repeat(TOPIC_MIN)));
        assert!(valid_topic(&"a".repeat(TOPIC_MAX)));
    }

    #[test]
    fn un_topic_trop_court_vide_ou_illisible_est_refuse() {
        assert!(!valid_topic(""));
        assert!(!valid_topic("court"));
        assert!(!valid_topic(&"a".repeat(TOPIC_MAX + 1)));
        assert!(!valid_topic("lavande/topic"));
        assert!(!valid_topic("lavande topic"));
        assert!(!valid_topic("lavande.topic"));
    }

    /// Une erreur réseau lors d'un ping ne doit jamais recopier l'URL contenant
    /// le topic secret dans le message journalisé.
    #[tokio::test]
    async fn une_erreur_de_ping_ne_divulgue_jamais_le_topic() {
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(2))
            .build()
            .expect("client");
        let secret = "topic_super_secret_987654321";
        let error = super::ping(&client, "http://127.0.0.1:9", secret)
            .await
            .expect_err("port fermé");
        assert!(
            !error.contains(secret),
            "le topic secret a fuité dans le journal : {error}"
        );
    }
}
