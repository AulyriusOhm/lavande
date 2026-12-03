//! Client Rspamd : le verdict anti-spam d'un message, calculé sur ses octets
//! RFC 5322 avant tout triage. Rspamd vit sur la boucle locale, en clair :
//! aucun TLS ni authentification, et un délai si court qu'un Rspamd muet ne
//! retarde jamais la synchro.

use std::time::Duration;

use futures::stream::{self, StreamExt};
use lavande_mail::config::AccountConfig;
use lavande_mail::imap::{self};
use reqwest::header::CONTENT_TYPE;
use reqwest::Client;
use serde::Deserialize;

use crate::error::ApiError;
use crate::state::AppState;

/// Rspamd répond en millisecondes quand il est là : au-delà, il n'y est pas.
const CHECK_TIMEOUT: Duration = Duration::from_secs(2);

/// Nombre de messages notés en parallèle, et borne du lot entier : une
/// première synchronisation de gros dossier ne doit pas retenir la veille plus
/// longtemps que le triage ne le fait.
const SCORING_CONCURRENCY: usize = 3;
const SCORING_BATCH_TIMEOUT: Duration = Duration::from_secs(8);

const KIND: &str = "rspamd";

#[derive(Clone, Debug, PartialEq)]
pub struct RspamdVerdict {
    pub score: f64,
    pub action: String,
}

/// Réponse `checkv2` : les champs utiles seulement, le reste (symboles,
/// explications) n'est pas stocké.
#[derive(Debug, Deserialize)]
struct CheckReply {
    score: f64,
    action: String,
}

/// Client du scoring. Un client par lot suffit : il porte le délai court et
/// ne garde aucun état.
pub fn http_client() -> Result<Client, ApiError> {
    Client::builder()
        .timeout(CHECK_TIMEOUT)
        .build()
        .map_err(|error| ApiError::internal(KIND, format!("client HTTP : {error}")))
}

/// Note un message : POST de ses octets bruts sur `/checkv2`. Une réponse non
/// 200 ou illisible est une erreur — l'appelant l'ignore, le mail n'est alors
/// simplement pas noté.
pub async fn check(client: &Client, url: &str, raw: &[u8]) -> Result<RspamdVerdict, ApiError> {
    let endpoint = format!("{}/checkv2", url.trim_end_matches('/'));
    let response = client
        .post(&endpoint)
        .header(CONTENT_TYPE, "message/rfc822")
        .body(raw.to_vec())
        .send()
        .await
        .map_err(|error| ApiError::transport(KIND, format!("{endpoint} injoignable : {error}")))?;
    let status = response.status();
    let bytes = response
        .bytes()
        .await
        .map_err(|error| ApiError::transport(KIND, format!("réponse interrompue : {error}")))?;
    if !status.is_success() {
        return Err(ApiError::gateway(
            KIND,
            format!("{endpoint} a répondu {status}"),
        ));
    }
    let reply: CheckReply = serde_json::from_slice(&bytes).map_err(|error| {
        ApiError::gateway(KIND, format!("verdict illisible sur {endpoint} : {error}"))
    })?;
    Ok(RspamdVerdict {
        score: reply.score,
        action: reply.action,
    })
}

/// `true` quand le verdict atteint le seuil de la configuration : un message
/// jamais noté (`None`) n'est jamais du spam.
pub fn is_spam(verdict_score: Option<f64>, threshold: f64) -> bool {
    verdict_score.is_some_and(|score| score >= threshold)
}

/// Note les messages que la synchronisation vient d'insérer. Le brut est relu
/// par une session IMAP à elle (`BODY.PEEK[]`, aucun `\Seen` posé) puis noté
/// par Rspamd, et le verdict est rangé dans le store.
///
/// Silencieux et borné : Rspamd absent, session qui traîne, uid disparu ou
/// lot expiré ne laissent qu'un message non noté. Le scoring ne fait jamais
/// échouer une synchro ni retarder une notification au-delà du lot.
pub async fn score_new_uids(
    state: &AppState,
    config: &AccountConfig,
    folder_path: &str,
    uids: &[u32],
) {
    if uids.is_empty() {
        return;
    }
    let Ok(settings) = state.decision_config() else {
        return;
    };
    if !settings.rspamd_enabled {
        return;
    }
    let url = settings.rspamd_url.trim();
    if url.is_empty() {
        return;
    }
    let Ok(client) = http_client() else {
        return;
    };
    let scoring = async {
        let mut session = match imap::connect_with(config, state.tls()).await {
            Ok(session) => session,
            Err(error) => {
                tracing::debug!(account = %config.id, error = %error, "session de scoring indisponible");
                return;
            }
        };
        let mut fetched = Vec::with_capacity(uids.len());
        for uid in uids {
            match imap::fetch_raw(&mut session, folder_path, *uid).await {
                Ok(raw) => fetched.push((*uid, raw)),
                Err(error) => tracing::debug!(
                    account = %config.id,
                    folder = folder_path,
                    uid,
                    error = %error,
                    "brut introuvable pour le scoring"
                ),
            }
        }
        if let Err(error) = session.logout().await {
            tracing::debug!(error = %error, "fermeture de la session de scoring");
        }
        stream::iter(fetched)
            .for_each_concurrent(SCORING_CONCURRENCY, |(uid, raw)| {
                let client = client.clone();
                async move {
                    let verdict = match check(&client, url, &raw).await {
                        Ok(verdict) => verdict,
                        Err(error) => {
                            tracing::debug!(
                                account = %config.id,
                                folder = folder_path,
                                uid,
                                error = %error.message(),
                                "verdict Rspamd ignoré"
                            );
                            return;
                        }
                    };
                    if let Err(error) = state.store().set_spam_score(
                        &config.id,
                        folder_path,
                        uid,
                        verdict.score,
                        &verdict.action,
                    ) {
                        tracing::debug!(
                            account = %config.id,
                            folder = folder_path,
                            uid,
                            error = %error,
                            "score Rspamd non rangé"
                        );
                    }
                }
            })
            .await;
    };
    if tokio::time::timeout(SCORING_BATCH_TIMEOUT, scoring)
        .await
        .is_err()
    {
        tracing::debug!(account = %config.id, folder = folder_path, "scoring Rspamd expiré");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use axum::extract::State as AxumState;
    use axum::http::StatusCode;
    use axum::routing::post;
    use axum::{Json, Router};
    use serde_json::json;

    #[test]
    fn un_message_jamais_note_n_est_pas_du_spam() {
        assert!(!is_spam(None, 6.0));
    }

    #[test]
    fn le_seuil_est_inclusif() {
        assert!(is_spam(Some(6.0), 6.0));
        assert!(is_spam(Some(7.5), 6.0));
        assert!(!is_spam(Some(5.9), 6.0));
    }

    /// Le démon Rspamd simulé : un POST `/checkv2` rend le verdict attendu, et
    /// tout autre chemin ou méthode est un refus.
    async fn start_mock(score: f64, action: &'static str) -> (String, Arc<AtomicUsize>) {
        let hits = Arc::new(AtomicUsize::new(0));
        let router = Router::new()
            .route(
                "/checkv2",
                post(
                    move |AxumState(counter): AxumState<Arc<AtomicUsize>>| async move {
                        counter.fetch_add(1, Ordering::SeqCst);
                        Json(json!({
                            "score": score,
                            "action": action,
                            "symbols": {"R_SPF_ALLOW": {"score": 0.0}},
                        }))
                    },
                ),
            )
            .with_state(hits.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("écoute");
        let address = listener.local_addr().expect("adresse");
        tokio::spawn(async move {
            axum::serve(listener, router).await.expect("serveur");
        });
        (format!("http://{address}"), hits)
    }

    #[tokio::test]
    async fn le_verdict_checkv2_est_lu() {
        let (url, hits) = start_mock(7.5, "add header").await;
        let client = http_client().expect("client");
        let verdict = check(&client, &url, b"Subject: gagnez gros\r\n\r\ncorps")
            .await
            .expect("verdict");
        assert_eq!(
            verdict,
            RspamdVerdict {
                score: 7.5,
                action: "add header".to_string(),
            }
        );
        assert_eq!(hits.load(Ordering::SeqCst), 1);
        assert!(is_spam(Some(verdict.score), 6.0));
    }

    /// Un Rspamd qui répond autre chose qu'un JSON exploitable est une erreur,
    /// jamais un verdict vide : le mail reste non noté.
    #[tokio::test]
    async fn une_reponse_illisible_est_une_erreur() {
        let router = Router::new().route(
            "/checkv2",
            post(|| async { (StatusCode::OK, "pas du JSON") }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("écoute");
        let address = listener.local_addr().expect("adresse");
        tokio::spawn(async move {
            axum::serve(listener, router).await.expect("serveur");
        });
        let client = http_client().expect("client");
        let error = check(&client, &format!("http://{address}"), b"Subject: x\r\n\r\n")
            .await
            .expect_err("refus");
        assert_eq!(error.kind(), KIND);
    }
}
