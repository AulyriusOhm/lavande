//! `/api/events`: flux SSE des changements détectés par la veille IDLE.
//!
//! Chaque trame porte son numéro de séquence, et un client qui revient avec
//! `Last-Event-ID` rejoue d'abord ce qu'il a manqué (plan §7). Un flux étiqueté
//! (`StreamTag`, posé par la garde du serveur pour un jeton d'appareil) se ferme
//! dès que son étiquette est close : c'est ainsi qu'une révocation coupe le
//! client immédiatement (plan §5).

use std::collections::VecDeque;
use std::convert::Infallible;
use std::sync::Arc;
use std::time::Duration;

use axum::extract::{Request, State};
use axum::response::sse::{Event as SseEvent, KeepAlive, Sse};
use axum::routing::get;
use axum::Router;
use futures::stream::Stream;
use tokio::sync::{broadcast, watch};

use crate::events::{Event, StreamTag};
use crate::state::AppState;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/api/events", get(events))
}

/// Ce qu'un flux a à dire : le rejeu déjà photographié, puis le direct. La
/// position `cursor` est le dernier numéro émis, ce qui déduplique
/// naturellement un événement présent à la fois dans le rejeu et dans le direct.
struct Feed {
    receiver: broadcast::Receiver<(u64, Event)>,
    cancel: Option<watch::Receiver<bool>>,
    pending: VecDeque<(u64, Event)>,
    cursor: u64,
}

async fn events(
    State(state): State<Arc<AppState>>,
    request: Request,
) -> Sse<impl Stream<Item = Result<SseEvent, Infallible>>> {
    let tag = request
        .extensions()
        .get::<StreamTag>()
        .map(|tag| tag.0.clone());
    let last_id = request
        .headers()
        .get("last-event-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.trim().parse::<u64>().ok())
        // Après redémarrage, l'ancien curseur ne doit pas masquer les nouveaux événements.
        .map(|id| id.min(state.events().current_seq()));
    // S'abonner **avant** de photographier l'anneau : un événement publié entre
    // les deux arrive alors dans les deux, et le curseur n'en émet qu'un.
    let (receiver, cancel) = match tag.as_deref() {
        Some(tag) => {
            let (receiver, cancel) = state.events().subscribe_tagged(tag);
            (receiver, Some(cancel))
        }
        None => (state.events().subscribe(), None),
    };
    let pending: VecDeque<(u64, Event)> = last_id
        .map(|last_id| state.events().replay_after(last_id))
        .unwrap_or_default()
        .into();
    let feed = Feed {
        receiver,
        cancel,
        pending,
        cursor: last_id.unwrap_or(0),
    };
    let stream = futures::stream::unfold(feed, |mut feed| async move {
        next_frame(&mut feed).await.map(|frame| (frame, feed))
    });
    Sse::new(stream).keep_alive(KeepAlive::new().interval(Duration::from_secs(20)))
}

/// Trame suivante du flux, `None` quand il doit se terminer : étiquette close
/// ou canal fermé.
async fn next_frame(feed: &mut Feed) -> Option<Result<SseEvent, Infallible>> {
    let Feed {
        receiver,
        cancel,
        pending,
        cursor,
    } = feed;
    loop {
        if cancel.as_ref().is_some_and(|cancel| *cancel.borrow()) {
            return None;
        }
        if let Some((seq, event)) = pending.pop_front() {
            if seq <= *cursor {
                continue;
            }
            *cursor = seq;
            let data = serde_json::to_string(&event).unwrap_or_default();
            return Some(Ok(SseEvent::default()
                .id(seq.to_string())
                .event(event.sse_name())
                .data(data)));
        }
        let received = match cancel.as_mut() {
            Some(cancel) => tokio::select! {
                received = receiver.recv() => received,
                _ = cancel.changed() => return None,
            },
            None => receiver.recv().await,
        };
        match received {
            Ok(item) => pending.push_back(item),
            // Un client plus lent que la file perd des trames : le rejeu par
            // `Last-Event-ID` est ce qui les lui rend, à la reconnexion.
            Err(broadcast::error::RecvError::Lagged(_)) => continue,
            Err(broadcast::error::RecvError::Closed) => return None,
        }
    }
}
