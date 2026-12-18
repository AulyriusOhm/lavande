//! `server.db` : état propre au serveur (sessions, appareils, planification,
//! préférences, cache agenda et caches IA), séparé de `mail.db` qui se reconstruit depuis IMAP.

use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use lavande_mail_api::error::ApiError;
use rusqlite::{Connection, OptionalExtension};

use crate::ai::types::{LlmExtraction, LlmExtractionStore};

pub const SERVER_DB_FILE: &str = "server.db";

/// Migrations embarquées, dans l'ordre : l'indice + 1 est la version que
/// `PRAGMA user_version` doit atteindre. Une phase suivante ajoute son fichier
/// à la fin, jamais ne réécrit un fichier déjà livré chez un exploitant.
const MIGRATIONS: &[&str] = &[
    include_str!("migrations/0001_events.sql"),
    include_str!("migrations/0002_auth.sql"),
    include_str!("migrations/0003_devices.sql"),
    include_str!("migrations/0004_phase3.sql"),
    include_str!("migrations/0005_ai.sql"),
    include_str!("migrations/0006_descriptions.sql"),
    include_str!("migrations/0007_planning_events.sql"),
    include_str!("migrations/0008_local_auth.sql"),
];

/// Horodatage des lignes `expires_at` : des secondes Unix, comparaison entière
/// en SQL, sans conversion ni fuseau à maintenir.
pub fn now_seconds() -> i64 {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(elapsed) => elapsed.as_secs() as i64,
        // Horloge antérieure à l'époque : seules des lignes déjà expirées en
        // sortiraient, donc 0 est le repli sûr plutôt qu'un panic au démarrage.
        Err(_) => 0,
    }
}

/// Horodatage en millisecondes. Les suggestions de la planification datent leur
/// entrée en millisecondes côté client (`Date.now()`) et cette valeur ordonne la
/// liste : la garder telle quelle évite une conversion qui inverserait deux
/// suggestions de la même seconde.
pub fn now_millis() -> i64 {
    match SystemTime::now().duration_since(UNIX_EPOCH) {
        Ok(elapsed) => elapsed.as_millis() as i64,
        Err(_) => 0,
    }
}

/// Erreur de `server.db` traduite en réponse d'API : les messages portent déjà la
/// colonne fautive, et le `kind` reste celui du store pour qu'un client distingue
/// une panne serveur d'un refus de configuration.
pub fn store_error(error: String) -> ApiError {
    ApiError::internal("store", error)
}

/// État OIDC en attente de retour navigateur : ce que `/auth/callback` doit
/// opposer au fournisseur, et rien de plus.
pub struct PendingState {
    pub nonce: String,
    pub verifier: String,
}

/// Identité derrière un cookie de session. `email` peut être vide quand le
/// fournisseur n'émet pas la revendication : le verrou se fait alors sur `sub`.
pub struct WebSession {
    pub sub: String,
    pub email: String,
}

/// Compte propriétaire local (auto-hébergement sans SSO externe).
pub struct LocalAuthRow {
    pub email: String,
    pub password_hash: String,
    pub totp_secret: Option<String>,
    pub totp_enabled: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

/// Appareil appairé (`revoked_at` est `None` tant qu'il est actif ; `push_topic`
/// est le canal ntfy éventuel).
pub struct Device {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub created_at: i64,
    pub last_seen_at: i64,
    pub revoked_at: Option<i64>,
    pub push_topic: Option<String>,
}

/// Une tâche de la planification, rendue comme le JSON que le client a écrit : le
/// serveur ne relit que ce qu'il réécrit.
pub struct PlanningTaskRow {
    pub payload: String,
}

/// Un rendez-vous de la planification, rendu comme le JSON que le client a
/// écrit — même contrat que `PlanningTaskRow`.
pub struct PlanningEventRow {
    pub payload: String,
}

/// Une suggestion de tâche ou de rendez-vous extraite d'un mail : le JSON du
/// client, son statut (`pending`, `accepted`, `dismissed`) et la tâche promue
/// quand elle a été acceptée.
pub struct SuggestionRow {
    pub payload: String,
    pub status: String,
    pub task_id: Option<String>,
}

/// Résumé en cache : le JSON du moteur et l'empreinte du jeu de mails qui l'a
/// produit. C'est la signature que la route compare à celle des mails du moment
/// pour savoir si le résumé est encore valable.
pub struct SummaryRow {
    pub signature: String,
    pub payload: String,
    pub updated_at: i64,
}

/// Description en cache : la phrase du modèle et l'empreinte du contenu qui l'a
/// produite. C'est cette empreinte que l'appelant compare au mail du moment.
pub struct DescriptionRow {
    pub phrase: String,
    pub content_hash: String,
}

/// Choix humain du mode Nettoyage, tel que le front le sérialise : `kept`,
/// `trashed` ou `archived`. `message_id` suit le mail quand il change de dossier
/// ou d'uid, comme la décision qui l'accompagne.
pub struct CleanupReviewRow {
    pub mail_key: String,
    pub message_id: Option<String>,
    pub action: String,
    pub reviewed_at: i64,
}

/// Dernier état connu d'une source d'agenda externe.
pub struct AgendaCacheRow {
    pub source_id: String,
    pub name: String,
    pub kind: String,
    pub events: String,
    pub refreshed_at: i64,
}

pub struct ServerDb {
    conn: Mutex<Connection>,
}

impl ServerDb {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, String> {
        let path = path.as_ref();
        let conn = Connection::open(path)
            .map_err(|error| format!("ouverture de {} : {error}", path.display()))?;
        Self::from_connection(conn)
    }

    /// Base éphémère des tests : une migration fraîche et son idempotence se
    /// vérifient sans toucher au disque.
    #[cfg(test)]
    pub fn open_in_memory() -> Result<Self, String> {
        let conn = Connection::open_in_memory()
            .map_err(|error| format!("ouverture de server.db en mémoire : {error}"))?;
        Self::from_connection(conn)
    }

    /// Mêmes réglages que le store du courrier : un seul écrivain à la fois, et
    /// une lecture (widget, SSE) ne bloque jamais une écriture.
    fn from_connection(conn: Connection) -> Result<Self, String> {
        conn.pragma_update(None, "foreign_keys", true)
            .map_err(|error| format!("PRAGMA foreign_keys de server.db : {error}"))?;
        let _ = conn.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0));
        let _ = conn.execute_batch(
            "PRAGMA synchronous = NORMAL;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -32000;
             PRAGMA mmap_size = 134217728;",
        );
        conn.busy_timeout(Duration::from_secs(5))
            .map_err(|error| format!("busy_timeout de server.db : {error}"))?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    /// Applique les migrations manquantes. Idempotente : appelée à chaque
    /// démarrage, elle ne touche à rien sur une base à jour, donc aucun état de
    /// version à maintenir ailleurs.
    pub fn migrate(&self) -> Result<(), String> {
        let mut conn = self.conn()?;
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .map_err(|error| format!("version de server.db illisible : {error}"))?;
        for (index, sql) in MIGRATIONS.iter().enumerate() {
            let target = index as i64 + 1;
            if target <= version {
                continue;
            }
            let tx = conn
                .transaction()
                .map_err(|error| format!("transaction de la migration {target} : {error}"))?;
            tx.execute_batch(sql)
                .map_err(|error| format!("migration {target} de server.db : {error}"))?;
            // La version est posée dans la transaction qui porte le schéma :
            // une migration interrompue ne laisse jamais de table à moitié créée
            // avec une version qui la dirait appliquée.
            tx.pragma_update(None, "user_version", target)
                .map_err(|error| {
                    format!("version de server.db après migration {target} : {error}")
                })?;
            tx.commit()
                .map_err(|error| format!("validation de la migration {target} : {error}"))?;
        }
        Ok(())
    }

    /// Enregistre un `state` OIDC avec son `nonce` et son vérificateur PKCE.
    pub fn insert_oidc_state(
        &self,
        state: &str,
        nonce: &str,
        verifier: &str,
        created_at: i64,
        expires_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO oidc_states (state, nonce, verifier, created_at, expires_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![state, nonce, verifier, created_at, expires_at],
            )
            .map_err(|error| format!("état OIDC non enregistré : {error}"))?;
        Ok(())
    }

    /// Lit **et** supprime l'état en une transaction : un `state` ne sert qu'une
    /// fois, et deux retours navigateur simultanés ne doivent pas pouvoir en
    /// tirer deux sessions. Un état expiré est traité comme inconnu.
    pub fn take_oidc_state(&self, state: &str, now: i64) -> Result<Option<PendingState>, String> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|error| format!("transaction de l'état OIDC : {error}"))?;
        let pending = tx
            .query_row(
                "SELECT nonce, verifier FROM oidc_states WHERE state = ?1 AND expires_at > ?2",
                rusqlite::params![state, now],
                |row| {
                    Ok(PendingState {
                        nonce: row.get(0)?,
                        verifier: row.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(|error| format!("état OIDC illisible : {error}"))?;
        if pending.is_some() {
            tx.execute("DELETE FROM oidc_states WHERE state = ?1", [state])
                .map_err(|error| format!("état OIDC non consommé : {error}"))?;
        }
        tx.commit()
            .map_err(|error| format!("consommation de l'état OIDC : {error}"))?;
        Ok(pending)
    }

    /// Ouvre une session : seul le condensat du cookie est écrit.
    pub fn insert_session(
        &self,
        token_hash: &str,
        sub: &str,
        email: &str,
        created_at: i64,
        expires_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO web_sessions (token_hash, sub, email, created_at, expires_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                rusqlite::params![token_hash, sub, email, created_at, expires_at],
            )
            .map_err(|error| format!("session non enregistrée : {error}"))?;
        Ok(())
    }

    /// Session encore valide pour ce condensat, `None` quand elle est inconnue
    /// ou périmée : l'appelant ne distingue pas les deux cas, seule compte la
    /// réponse « cette session ouvre-t-elle l'API ».
    pub fn session(&self, token_hash: &str, now: i64) -> Result<Option<WebSession>, String> {
        self.conn()?
            .query_row(
                "SELECT sub, email FROM web_sessions WHERE token_hash = ?1 AND expires_at > ?2",
                rusqlite::params![token_hash, now],
                |row| {
                    Ok(WebSession {
                        sub: row.get(0)?,
                        email: row.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(|error| format!("session illisible : {error}"))
    }

    pub fn delete_session(&self, token_hash: &str) -> Result<(), String> {
        self.conn()?
            .execute(
                "DELETE FROM web_sessions WHERE token_hash = ?1",
                [token_hash],
            )
            .map_err(|error| format!("session non supprimée : {error}"))?;
        Ok(())
    }

    pub fn delete_other_sessions(&self, keep_token_hash: Option<&str>) -> Result<usize, String> {
        let conn = self.conn()?;
        match keep_token_hash {
            Some(hash) => conn
                .execute("DELETE FROM web_sessions WHERE token_hash != ?1", [hash])
                .map_err(|error| format!("autres sessions non supprimées : {error}")),
            None => conn
                .execute("DELETE FROM web_sessions", [])
                .map_err(|error| format!("sessions non supprimées : {error}")),
        }
    }

    pub fn local_auth(&self) -> Result<Option<LocalAuthRow>, String> {
        self.conn()?
            .query_row(
                "SELECT email, password_hash, totp_secret, totp_enabled, created_at, updated_at \
                 FROM local_auth WHERE id = 1",
                [],
                |row| {
                    Ok(LocalAuthRow {
                        email: row.get(0)?,
                        password_hash: row.get(1)?,
                        totp_secret: row.get(2)?,
                        totp_enabled: row.get::<_, i64>(3)? != 0,
                        created_at: row.get(4)?,
                        updated_at: row.get(5)?,
                    })
                },
            )
            .optional()
            .map_err(|error| format!("auth locale illisible : {error}"))
    }

    pub fn create_local_auth(
        &self,
        email: &str,
        password_hash: &str,
        now: i64,
    ) -> Result<bool, String> {
        let inserted = self
            .conn()?
            .execute(
                "INSERT OR IGNORE INTO local_auth (id, email, password_hash, totp_secret, totp_enabled, created_at, updated_at) \
                 VALUES (1, ?1, ?2, NULL, 0, ?3, ?3)",
                rusqlite::params![email, password_hash, now],
            )
            .map_err(|error| format!("auth locale non créée : {error}"))?;
        Ok(inserted > 0)
    }

    pub fn update_local_password(&self, password_hash: &str, now: i64) -> Result<bool, String> {
        let updated = self
            .conn()?
            .execute(
                "UPDATE local_auth SET password_hash = ?1, updated_at = ?2 WHERE id = 1",
                rusqlite::params![password_hash, now],
            )
            .map_err(|error| format!("mot de passe non mis à jour : {error}"))?;
        Ok(updated > 0)
    }

    pub fn set_local_totp_pending(&self, secret: &str, now: i64) -> Result<bool, String> {
        let updated = self
            .conn()?
            .execute(
                "UPDATE local_auth SET totp_secret = ?1, totp_enabled = 0, updated_at = ?2 WHERE id = 1",
                rusqlite::params![secret, now],
            )
            .map_err(|error| format!("secret TOTP non enregistré : {error}"))?;
        Ok(updated > 0)
    }

    pub fn enable_local_totp(&self, now: i64) -> Result<bool, String> {
        let updated = self
            .conn()?
            .execute(
                "UPDATE local_auth SET totp_enabled = 1, updated_at = ?1 WHERE id = 1 AND totp_secret IS NOT NULL",
                rusqlite::params![now],
            )
            .map_err(|error| format!("TOTP non activé : {error}"))?;
        Ok(updated > 0)
    }

    pub fn disable_local_totp(&self, now: i64) -> Result<bool, String> {
        let updated = self
            .conn()?
            .execute(
                "UPDATE local_auth SET totp_secret = NULL, totp_enabled = 0, updated_at = ?1 WHERE id = 1",
                rusqlite::params![now],
            )
            .map_err(|error| format!("TOTP non désactivé : {error}"))?;
        Ok(updated > 0)
    }

    /// Enregistre un appareil appairé : seul le condensat du jeton `lvd_…` est
    /// écrit, donc `server.db` ne permet jamais de rejouer un jeton.
    pub fn insert_device(
        &self,
        id: &str,
        name: &str,
        kind: &str,
        token_hash: &str,
        created_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO devices (id, name, kind, token_hash, created_at, last_seen_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
                rusqlite::params![id, name, kind, token_hash, created_at],
            )
            .map_err(|error| format!("appareil non enregistré : {error}"))?;
        Ok(())
    }

    /// Appareil encore autorisé pour ce condensat, `None` quand il est inconnu
    /// **ou** révoqué : l'appelant n'a pas à distinguer les deux cas, seule
    /// compte la réponse « ce jeton ouvre-t-il l'API ».
    pub fn device_by_token_hash(&self, token_hash: &str) -> Result<Option<Device>, String> {
        self.conn()?
            .query_row(
                "SELECT id, name, kind, created_at, last_seen_at, revoked_at, push_topic \
                 FROM devices WHERE token_hash = ?1 AND revoked_at IS NULL",
                [token_hash],
                device_row,
            )
            .optional()
            .map_err(|error| format!("appareil illisible : {error}"))
    }

    /// Appareil par identifiant, révoqué compris : c'est ce que la liste des
    /// appareils et `/api/server/me` affichent.
    pub fn device_by_id(&self, id: &str) -> Result<Option<Device>, String> {
        self.conn()?
            .query_row(
                "SELECT id, name, kind, created_at, last_seen_at, revoked_at, push_topic \
                 FROM devices WHERE id = ?1",
                [id],
                device_row,
            )
            .optional()
            .map_err(|error| format!("appareil illisible : {error}"))
    }

    /// Dernière activité d'un appareil. Appelée à la fréquence de la garde, pas
    /// à celle de chaque requête (voir `auth::require_session_or_token`).
    pub fn touch_device_last_seen(&self, id: &str, now: i64) -> Result<(), String> {
        self.conn()?
            .execute(
                "UPDATE devices SET last_seen_at = ?2 WHERE id = ?1",
                rusqlite::params![id, now],
            )
            .map_err(|error| format!("dernière activité non enregistrée : {error}"))?;
        Ok(())
    }

    /// Tous les appareils, du plus récent au plus ancien.
    pub fn list_devices(&self) -> Result<Vec<Device>, String> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare(
                "SELECT id, name, kind, created_at, last_seen_at, revoked_at, push_topic \
                 FROM devices ORDER BY created_at DESC, id DESC",
            )
            .map_err(|error| format!("appareils illisibles : {error}"))?;
        let devices = statement
            .query_map([], device_row)
            .map_err(|error| format!("appareils illisibles : {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("appareils illisibles : {error}"))?;
        Ok(devices)
    }

    /// Révoque un appareil ; rend `false` quand l'identifiant est inconnu, ce qui
    /// distingue le 404 du 204. Révoquer deux fois rend `true` les deux fois et
    /// laisse la première date : la révocation est idempotente.
    pub fn revoke_device(&self, id: &str, now: i64) -> Result<bool, String> {
        let rows = self
            .conn()?
            .execute(
                "UPDATE devices SET revoked_at = COALESCE(revoked_at, ?2) WHERE id = ?1",
                rusqlite::params![id, now],
            )
            .map_err(|error| format!("appareil non révoqué : {error}"))?;
        Ok(rows > 0)
    }

    /// Enregistre un code d'appairage, à nouveau sous forme de condensat.
    pub fn insert_pairing_code(
        &self,
        code_hash: &str,
        created_at: i64,
        expires_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO pairing_codes (code_hash, created_at, expires_at) \
                 VALUES (?1, ?2, ?3)",
                rusqlite::params![code_hash, created_at, expires_at],
            )
            .map_err(|error| format!("code d'appairage non enregistré : {error}"))?;
        Ok(())
    }

    /// Consomme un code d'appairage et enregistre l'appareil dans la même
    /// transaction : un échec d'écriture ne brûle pas le code, et deux échanges
    /// simultanés du même code ne peuvent pas ouvrir deux appareils.
    pub fn redeem_pairing_code(
        &self,
        code_hash: &str,
        now: i64,
        id: &str,
        name: &str,
        kind: &str,
        token_hash: &str,
    ) -> Result<bool, String> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|error| format!("transaction du code d'appairage : {error}"))?;
        let known = tx
            .query_row(
                "SELECT 1 FROM pairing_codes WHERE code_hash = ?1 AND expires_at > ?2",
                rusqlite::params![code_hash, now],
                |_| Ok(()),
            )
            .optional()
            .map_err(|error| format!("code d'appairage illisible : {error}"))?
            .is_some();
        if !known {
            return Ok(false);
        }
        tx.execute(
            "DELETE FROM pairing_codes WHERE code_hash = ?1",
            [code_hash],
        )
        .map_err(|error| format!("code d'appairage non consommé : {error}"))?;
        tx.execute(
            "INSERT INTO devices (id, name, kind, token_hash, created_at, last_seen_at) \
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            rusqlite::params![id, name, kind, token_hash, now],
        )
        .map_err(|error| format!("appareil non enregistré : {error}"))?;
        tx.commit()
            .map_err(|error| format!("validation de l'échange d'appairage : {error}"))?;
        Ok(true)
    }

    /// Lit **et** supprime le code en une transaction : deux échanges simultanés
    /// du même code ne peuvent pas ouvrir deux appareils. Un code expiré est
    /// traité comme inconnu, et sa ligne est laissée à la purge.
    pub fn take_pairing_code(&self, code_hash: &str, now: i64) -> Result<bool, String> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|error| format!("transaction du code d'appairage : {error}"))?;
        let known = tx
            .query_row(
                "SELECT 1 FROM pairing_codes WHERE code_hash = ?1 AND expires_at > ?2",
                rusqlite::params![code_hash, now],
                |_| Ok(()),
            )
            .optional()
            .map_err(|error| format!("code d'appairage illisible : {error}"))?
            .is_some();
        if known {
            tx.execute(
                "DELETE FROM pairing_codes WHERE code_hash = ?1",
                [code_hash],
            )
            .map_err(|error| format!("code d'appairage non consommé : {error}"))?;
        }
        tx.commit()
            .map_err(|error| format!("consommation du code d'appairage : {error}"))?;
        Ok(known)
    }

    /// Topic de réveil push d'un appareil ; `None` le désinscrit. Rend `false`
    /// quand l'appareil est inconnu, ce qui distingue le 404 du 204.
    pub fn set_device_push_topic(&self, id: &str, topic: Option<&str>) -> Result<bool, String> {
        let rows = self
            .conn()?
            .execute(
                "UPDATE devices SET push_topic = ?2 WHERE id = ?1",
                rusqlite::params![id, topic],
            )
            .map_err(|error| format!("topic de push non enregistré : {error}"))?;
        Ok(rows > 0)
    }

    /// Appareils à réveiller : identifiant (clé du cooldown) et topic, les
    /// révoqués et les muets exclus. La révocation coupe donc aussi le push,
    /// sans qu'un second état à maintenir le dise.
    pub fn push_targets(&self) -> Result<Vec<(String, String)>, String> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare(
                "SELECT id, push_topic FROM devices \
                 WHERE revoked_at IS NULL AND push_topic IS NOT NULL ORDER BY id",
            )
            .map_err(|error| format!("appareils à réveiller illisibles : {error}"))?;
        let targets = statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|error| format!("appareils à réveiller illisibles : {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("appareils à réveiller illisibles : {error}"))?;
        Ok(targets)
    }

    /// Toutes les tâches, la plus récemment écrite d'abord : une liste de
    /// planification se relit par activité, et le client trie les états à
    /// l'affichage (il connaît ses colonnes, pas le serveur).
    pub fn planning_tasks(&self) -> Result<Vec<PlanningTaskRow>, String> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare("SELECT payload FROM planning_tasks ORDER BY updated_at DESC, id DESC")
            .map_err(|error| format!("tâches illisibles : {error}"))?;
        let tasks = statement
            .query_map([], |row| {
                Ok(PlanningTaskRow {
                    payload: row.get(0)?,
                })
            })
            .map_err(|error| format!("tâches illisibles : {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("tâches illisibles : {error}"))?;
        Ok(tasks)
    }

    /// Écrit une tâche entière : le client est la seule source de vérité de son
    /// contenu, un `PUT` remplace donc la ligne au lieu de la fusionner.
    pub fn upsert_planning_task(
        &self,
        id: &str,
        payload: &str,
        state: &str,
        updated_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO planning_tasks (id, payload, state, updated_at) \
                 VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(id) DO UPDATE SET \
                 payload = excluded.payload, state = excluded.state, \
                 updated_at = excluded.updated_at",
                rusqlite::params![id, payload, state, updated_at],
            )
            .map_err(|error| format!("tâche non enregistrée : {error}"))?;
        Ok(())
    }

    /// Supprime une tâche ; rend `false` quand elle n'existait pas (404).
    pub fn delete_planning_task(&self, id: &str) -> Result<bool, String> {
        let rows = self
            .conn()?
            .execute("DELETE FROM planning_tasks WHERE id = ?1", [id])
            .map_err(|error| format!("tâche non supprimée : {error}"))?;
        Ok(rows > 0)
    }

    /// Rendez-vous, le plus récemment écrit d'abord. Le client trie à
    /// l'affichage (il connaît son agenda, le serveur non).
    pub fn planning_events(&self) -> Result<Vec<PlanningEventRow>, String> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare("SELECT payload FROM planning_events ORDER BY updated_at DESC, id DESC")
            .map_err(|error| format!("rendez-vous illisibles : {error}"))?;
        let events = statement
            .query_map([], |row| {
                Ok(PlanningEventRow {
                    payload: row.get(0)?,
                })
            })
            .map_err(|error| format!("rendez-vous illisibles : {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("rendez-vous illisibles : {error}"))?;
        Ok(events)
    }

    /// Écrit un rendez-vous entier : comme pour les tâches, le client est la
    /// seule source de vérité de son contenu, un `PUT` remplace la ligne.
    pub fn upsert_planning_event(
        &self,
        id: &str,
        payload: &str,
        updated_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO planning_events (id, payload, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, \
                 updated_at = excluded.updated_at",
                rusqlite::params![id, payload, updated_at],
            )
            .map_err(|error| format!("rendez-vous non enregistré : {error}"))?;
        Ok(())
    }

    /// Supprime un rendez-vous ; rend `false` quand il n'existait pas (404).
    pub fn delete_planning_event(&self, id: &str) -> Result<bool, String> {
        let rows = self
            .conn()?
            .execute("DELETE FROM planning_events WHERE id = ?1", [id])
            .map_err(|error| format!("rendez-vous non supprimé : {error}"))?;
        Ok(rows > 0)
    }

    /// Suggestions, la plus récente d'abord. `COALESCE(timestamp, 0)` classe
    /// une suggestion sans date après celles qui en ont une.
    pub fn planning_suggestions(&self) -> Result<Vec<SuggestionRow>, String> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare(
                "SELECT payload, status, task_id FROM planning_suggestions \
                 ORDER BY COALESCE(timestamp, 0) DESC, id DESC",
            )
            .map_err(|error| format!("suggestions illisibles : {error}"))?;
        let suggestions = statement
            .query_map([], suggestion_row)
            .map_err(|error| format!("suggestions illisibles : {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("suggestions illisibles : {error}"))?;
        Ok(suggestions)
    }

    pub fn planning_suggestion(&self, id: &str) -> Result<Option<SuggestionRow>, String> {
        self.conn()?
            .query_row(
                "SELECT payload, status, task_id FROM planning_suggestions WHERE id = ?1",
                [id],
                suggestion_row,
            )
            .optional()
            .map_err(|error| format!("suggestion illisible : {error}"))
    }

    /// Enregistre une suggestion inconnue en `pending`.
    pub fn insert_planning_suggestion(
        &self,
        id: &str,
        payload: &str,
        task_id: Option<&str>,
        timestamp: Option<i64>,
        updated_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO planning_suggestions \
                 (id, payload, status, task_id, timestamp, updated_at) \
                 VALUES (?1, ?2, 'pending', ?3, ?4, ?5)",
                rusqlite::params![id, payload, task_id, timestamp, updated_at],
            )
            .map_err(|error| format!("suggestion non enregistrée : {error}"))?;
        Ok(())
    }

    /// Remet à l'heure une suggestion encore en attente : elle remonte en tête
    /// de liste sans perdre son statut. Une suggestion acceptée ou écartée n'est
    /// pas touchée — rend `false` et laisse l'appelant répondre « rien à faire ».
    pub fn restamp_planning_suggestion(
        &self,
        id: &str,
        payload: &str,
        timestamp: i64,
        updated_at: i64,
    ) -> Result<bool, String> {
        let rows = self
            .conn()?
            .execute(
                "UPDATE planning_suggestions SET payload = ?2, timestamp = ?3, updated_at = ?4 \
                 WHERE id = ?1 AND status = 'pending'",
                rusqlite::params![id, payload, timestamp, updated_at],
            )
            .map_err(|error| format!("suggestion non remise à l'heure : {error}"))?;
        Ok(rows > 0)
    }

    /// Change le statut d'une suggestion encore en attente ; `false` quand elle
    /// est inconnue ou déjà décidée. Le lien `task_id` n'est jamais écrasé.
    pub fn set_suggestion_status(
        &self,
        id: &str,
        status: &str,
        updated_at: i64,
    ) -> Result<bool, String> {
        let rows = self
            .conn()?
            .execute(
                "UPDATE planning_suggestions SET status = ?2, updated_at = ?3 \
                 WHERE id = ?1 AND status = 'pending'",
                rusqlite::params![id, status, updated_at],
            )
            .map_err(|error| format!("statut de suggestion non écrit : {error}"))?;
        Ok(rows > 0)
    }

    /// Insère ou remplace une suggestion avec son statut complet (restauration/migration).
    pub fn upsert_planning_suggestion_full(
        &self,
        id: &str,
        payload: &str,
        status: &str,
        task_id: Option<&str>,
        timestamp: Option<i64>,
        updated_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO planning_suggestions \
                 (id, payload, status, task_id, timestamp, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6) \
                 ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, \
                 status = excluded.status, task_id = excluded.task_id, \
                 timestamp = excluded.timestamp, updated_at = excluded.updated_at",
                rusqlite::params![id, payload, status, task_id, timestamp, updated_at],
            )
            .map_err(|error| format!("suggestion non enregistrée : {error}"))?;
        Ok(())
    }

    /// Vide tâches, suggestions et rendez-vous (mode « Remplacer » lors d'une restauration).
    pub fn clear_planning(&self) -> Result<(), String> {
        let conn = self.conn()?;
        conn.execute_batch(
            "DELETE FROM planning_tasks;
             DELETE FROM planning_suggestions;
             DELETE FROM planning_events;",
        )
        .map_err(|error| format!("vidage de la planification : {error}"))
    }

    /// Accepte une suggestion **et** écrit sa tâche dans la même transaction :
    /// une panne entre les deux laisserait une suggestion acceptée sans tâche,
    /// que le client ne pourrait plus ni retrouver ni défaire.
    pub fn accept_suggestion(
        &self,
        id: &str,
        task_id: &str,
        task_payload: &str,
        task_state: &str,
        updated_at: i64,
    ) -> Result<bool, String> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|error| format!("transaction d'acceptation : {error}"))?;
        let rows = tx
            .execute(
                "UPDATE planning_suggestions SET status = 'accepted', task_id = ?2, \
                 updated_at = ?3 WHERE id = ?1",
                rusqlite::params![id, task_id, updated_at],
            )
            .map_err(|error| format!("suggestion non acceptée : {error}"))?;
        if rows == 0 {
            return Ok(false);
        }
        tx.execute(
            "INSERT INTO planning_tasks (id, payload, state, updated_at) \
             VALUES (?1, ?2, ?3, ?4) \
             ON CONFLICT(id) DO UPDATE SET \
             payload = excluded.payload, state = excluded.state, updated_at = excluded.updated_at",
            rusqlite::params![task_id, task_payload, task_state, updated_at],
        )
        .map_err(|error| format!("tâche acceptée non enregistrée : {error}"))?;
        tx.commit()
            .map_err(|error| format!("validation de l'acceptation : {error}"))?;
        Ok(true)
    }

    /// Défait une promotion : la tâche réellement liée à la suggestion est
    /// supprimée et la suggestion repasse en attente, dans la même transaction.
    /// `false` quand la suggestion est inconnue ; une suggestion jamais promue
    /// rend `true` sans rien supprimer.
    pub fn unpromote_suggestion(&self, id: &str, updated_at: i64) -> Result<bool, String> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|error| format!("transaction de dépromotion : {error}"))?;
        let task_id: Option<String> = tx
            .query_row(
                "SELECT task_id FROM planning_suggestions WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("suggestion illisible : {error}"))?
            .flatten();
        let rows = tx
            .execute(
                "UPDATE planning_suggestions SET status = 'pending', task_id = NULL, \
                 updated_at = ?2 WHERE id = ?1",
                rusqlite::params![id, updated_at],
            )
            .map_err(|error| format!("suggestion non dépromue : {error}"))?;
        if rows == 0 {
            return Ok(false);
        }
        if let Some(task_id) = task_id {
            tx.execute("DELETE FROM planning_tasks WHERE id = ?1", [task_id])
                .map_err(|error| format!("tâche promue non supprimée : {error}"))?;
        }
        tx.commit()
            .map_err(|error| format!("validation de la dépromotion : {error}"))?;
        Ok(true)
    }

    /// Le document de préférences, `None` tant que rien n'a été écrit.
    pub fn prefs(&self) -> Result<Option<String>, String> {
        self.conn()?
            .query_row(
                "SELECT value FROM server_prefs WHERE key = 'prefs'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("préférences illisibles : {error}"))
    }

    /// Remplace le document de préférences : le client envoie l'objet entier, il
    /// n'y a pas de fusion partielle à tenter côté serveur.
    pub fn set_prefs(&self, value: &str, updated_at: i64) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO server_prefs (key, value, updated_at) VALUES ('prefs', ?1, ?2) \
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, \
                 updated_at = excluded.updated_at",
                rusqlite::params![value, updated_at],
            )
            .map_err(|error| format!("préférences non enregistrées : {error}"))?;
        Ok(())
    }

    /// Les définitions de calendriers du client, `None` tant que rien n'a été
    /// écrit.
    pub fn calendar_definitions(&self) -> Result<Option<String>, String> {
        self.conn()?
            .query_row(
                "SELECT value FROM server_prefs WHERE key = 'calendars'",
                [],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("définitions de calendriers illisibles : {error}"))
    }

    /// Remplace les définitions de calendriers : comme les préférences, le client
    /// envoie la liste entière et la dernière écriture gagne.
    pub fn set_calendar_definitions(&self, value: &str, updated_at: i64) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO server_prefs (key, value, updated_at) VALUES ('calendars', ?1, ?2) \
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, \
                 updated_at = excluded.updated_at",
                rusqlite::params![value, updated_at],
            )
            .map_err(|error| format!("définitions de calendriers non enregistrées : {error}"))?;
        Ok(())
    }

    /// Cache d'agenda, trié par nom pour que la réponse soit stable d'un
    /// rafraîchissement à l'autre.
    pub fn agenda_cache(&self) -> Result<Vec<AgendaCacheRow>, String> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare(
                "SELECT source_id, name, kind, events, refreshed_at \
                 FROM external_calendar_cache ORDER BY name, source_id",
            )
            .map_err(|error| format!("cache d'agenda illisible : {error}"))?;
        let sources = statement
            .query_map([], |row| {
                Ok(AgendaCacheRow {
                    source_id: row.get(0)?,
                    name: row.get(1)?,
                    kind: row.get(2)?,
                    events: row.get(3)?,
                    refreshed_at: row.get(4)?,
                })
            })
            .map_err(|error| format!("cache d'agenda illisible : {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("cache d'agenda illisible : {error}"))?;
        Ok(sources)
    }

    /// Écrit l'état d'une source : une source en échec n'appelle simplement pas
    /// cette méthode, donc son ancienne ligne (et sa date) reste lisible.
    pub fn upsert_agenda_source(
        &self,
        source_id: &str,
        name: &str,
        kind: &str,
        events: &str,
        refreshed_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO external_calendar_cache \
                 (source_id, name, kind, events, refreshed_at) VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT(source_id) DO UPDATE SET name = excluded.name, \
                 kind = excluded.kind, events = excluded.events, \
                 refreshed_at = excluded.refreshed_at",
                rusqlite::params![source_id, name, kind, events, refreshed_at],
            )
            .map_err(|error| format!("cache d'agenda non écrit : {error}"))?;
        Ok(())
    }

    /// Retire une source supprimée du cache d'agenda ; rend `true` si une ligne
    /// existait, afin de signaler le changement sur le flux SSE.
    pub fn delete_agenda_source(&self, source_id: &str) -> Result<bool, String> {
        let rows = self
            .conn()?
            .execute(
                "DELETE FROM external_calendar_cache WHERE source_id = ?1",
                [source_id],
            )
            .map_err(|error| format!("cache d'agenda non purgé : {error}"))?;
        Ok(rows > 0)
    }

    /// Extraction LLM déjà calculée pour ce mail, `None` tant qu'aucune passe ne
    /// l'a produite. Le contenu est relu tel quel : c'est l'appelant qui compare
    /// `content_hash` au mail du moment, parce que lui seul connaît l'empreinte
    /// attendue.
    pub fn llm_extraction(&self, mail_key: &str) -> Result<Option<LlmExtraction>, String> {
        let payload = self
            .conn()?
            .query_row(
                "SELECT payload FROM llm_extractions WHERE mail_key = ?1",
                [mail_key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("extraction LLM illisible : {error}"))?;
        let Some(payload) = payload else {
            return Ok(None);
        };
        serde_json::from_str(&payload)
            .map(Some)
            .map_err(|error| format!("extraction LLM « {mail_key} » illisible : {error}"))
    }

    /// Écrit un lot d'extractions dans une seule transaction : une passe de résumé
    /// en produit jusqu'à quarante, et une panne au milieu ne doit pas laisser la
    /// moitié du lot en cache — les mails manquants seraient repayés au modèle.
    /// Une entrée de même clé remplace la précédente, empreinte de contenu
    /// comprise, donc une extraction d'un contenu qui a changé ne survit pas.
    pub fn put_llm_extractions(&self, entries: &[LlmExtraction]) -> Result<(), String> {
        if entries.is_empty() {
            return Ok(());
        }
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|error| format!("transaction des extractions LLM : {error}"))?;
        for entry in entries {
            let payload = serde_json::to_string(entry)
                .map_err(|error| format!("extraction LLM non sérialisée : {error}"))?;
            tx.execute(
                "INSERT INTO llm_extractions \
                 (mail_key, message_id, content_hash, payload, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT(mail_key) DO UPDATE SET \
                 message_id = excluded.message_id, content_hash = excluded.content_hash, \
                 payload = excluded.payload, updated_at = excluded.updated_at",
                rusqlite::params![
                    entry.mail_key,
                    entry.message_id,
                    entry.content_hash,
                    payload,
                    entry.updated_at,
                ],
            )
            .map_err(|error| format!("extraction « {} » non écrite : {error}", entry.mail_key))?;
        }
        tx.commit()
            .map_err(|error| format!("validation des extractions LLM : {error}"))
    }

    /// Résumé enregistré pour une portée et une période, avec la signature des
    /// mails qu'il a résumés.
    pub fn summary(&self, scope: &str, period: &str) -> Result<Option<SummaryRow>, String> {
        self.conn()?
            .query_row(
                "SELECT signature, payload, updated_at FROM summaries \
                 WHERE scope = ?1 AND period = ?2",
                rusqlite::params![scope, period],
                |row| {
                    Ok(SummaryRow {
                        signature: row.get(0)?,
                        payload: row.get(1)?,
                        updated_at: row.get(2)?,
                    })
                },
            )
            .optional()
            .map_err(|error| format!("résumé illisible : {error}"))
    }

    /// Remplace le résumé d'une période : une seule ligne par portée et période,
    /// c'est le dernier état connu qui vaut.
    pub fn put_summary(
        &self,
        scope: &str,
        period: &str,
        signature: &str,
        payload: &str,
        updated_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO summaries (scope, period, signature, payload, updated_at) \
                 VALUES (?1, ?2, ?3, ?4, ?5) \
                 ON CONFLICT(scope, period) DO UPDATE SET \
                 signature = excluded.signature, payload = excluded.payload, \
                 updated_at = excluded.updated_at",
                rusqlite::params![scope, period, signature, payload, updated_at],
            )
            .map_err(|error| format!("résumé non enregistré : {error}"))?;
        Ok(())
    }

    /// Description d'un mail déjà calculée, avec l'empreinte de son contenu :
    /// `None` tant que le worker n'en a pas produit, ou que le mail est inconnu.
    pub fn description(&self, mail_key: &str) -> Result<Option<DescriptionRow>, String> {
        self.conn()?
            .query_row(
                "SELECT phrase, content_hash FROM descriptions WHERE mail_key = ?1",
                [mail_key],
                |row| {
                    Ok(DescriptionRow {
                        phrase: row.get(0)?,
                        content_hash: row.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(|error| format!("description « {mail_key} » illisible : {error}"))
    }

    /// Enregistre la phrase d'un mail : la dernière description d'un contenu
    /// donné remplace la précédente.
    pub fn put_description(
        &self,
        mail_key: &str,
        phrase: &str,
        content_hash: &str,
        updated_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO descriptions (mail_key, phrase, content_hash, updated_at) \
                 VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(mail_key) DO UPDATE SET phrase = excluded.phrase, \
                 content_hash = excluded.content_hash, updated_at = excluded.updated_at",
                rusqlite::params![mail_key, phrase, content_hash, updated_at],
            )
            .map_err(|error| format!("description « {mail_key} » non enregistrée : {error}"))?;
        Ok(())
    }

    /// Analyse à la demande déjà calculée pour cette clé, `None` quand le mail ou
    /// les options ont changé depuis la dernière analyse.
    pub fn cached_analyse(&self, key: &str) -> Result<Option<String>, String> {
        self.conn()?
            .query_row(
                "SELECT payload FROM analyse_cache WHERE key = ?1",
                [key],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(|error| format!("analyse en cache illisible : {error}"))
    }

    pub fn put_cached_analyse(
        &self,
        key: &str,
        payload: &str,
        updated_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO analyse_cache (key, payload, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(key) DO UPDATE SET payload = excluded.payload, \
                 updated_at = excluded.updated_at",
                rusqlite::params![key, payload, updated_at],
            )
            .map_err(|error| format!("analyse non enregistrée : {error}"))?;
        Ok(())
    }

    /// Choix du mode Nettoyage, le plus récemment revu d'abord.
    pub fn cleanup_reviews(&self) -> Result<Vec<CleanupReviewRow>, String> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare(
                "SELECT mail_key, message_id, action, reviewed_at FROM cleanup_reviews \
                 ORDER BY reviewed_at DESC, mail_key",
            )
            .map_err(|error| format!("choix de nettoyage illisibles : {error}"))?;
        let reviews = statement
            .query_map([], |row| {
                Ok(CleanupReviewRow {
                    mail_key: row.get(0)?,
                    message_id: row.get(1)?,
                    action: row.get(2)?,
                    reviewed_at: row.get(3)?,
                })
            })
            .map_err(|error| format!("choix de nettoyage illisibles : {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("choix de nettoyage illisibles : {error}"))?;
        Ok(reviews)
    }

    /// Enregistre le choix d'un mail : le dernier geste de l'utilisateur vaut,
    /// sur cet appareil comme sur les autres.
    pub fn put_cleanup_review(
        &self,
        mail_key: &str,
        message_id: Option<&str>,
        action: &str,
        reviewed_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO cleanup_reviews (mail_key, message_id, action, reviewed_at) \
                 VALUES (?1, ?2, ?3, ?4) \
                 ON CONFLICT(mail_key) DO UPDATE SET message_id = excluded.message_id, \
                 action = excluded.action, reviewed_at = excluded.reviewed_at",
                rusqlite::params![mail_key, message_id, action, reviewed_at],
            )
            .map_err(|error| format!("choix de nettoyage non enregistré : {error}"))?;
        Ok(())
    }

    /// Oublie un choix ; rend `false` quand il n'existait pas (404).
    pub fn delete_cleanup_review(&self, mail_key: &str) -> Result<bool, String> {
        let rows = self
            .conn()?
            .execute(
                "DELETE FROM cleanup_reviews WHERE mail_key = ?1",
                [mail_key],
            )
            .map_err(|error| format!("choix de nettoyage non supprimé : {error}"))?;
        Ok(rows > 0)
    }

    /// Expéditeurs protégés, triés : la liste est comparée à celle du front, qui
    /// la trie aussi, et une même adresse ne doit pas apparaître deux fois.
    pub fn protected_senders(&self) -> Result<Vec<String>, String> {
        let conn = self.conn()?;
        let mut statement = conn
            .prepare("SELECT sender FROM protected_senders WHERE protected = 1 ORDER BY sender")
            .map_err(|error| format!("expéditeurs protégés illisibles : {error}"))?;
        let senders = statement
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|error| format!("expéditeurs protégés illisibles : {error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("expéditeurs protégés illisibles : {error}"))?;
        Ok(senders)
    }

    /// Protège ou déprotège une adresse : la ligne survit à la déprotection, avec
    /// sa date, pour qu'on sache quand le choix a été fait.
    pub fn set_sender_protected(
        &self,
        sender: &str,
        protected: bool,
        updated_at: i64,
    ) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO protected_senders (sender, protected, updated_at) \
                 VALUES (?1, ?2, ?3) \
                 ON CONFLICT(sender) DO UPDATE SET protected = excluded.protected, \
                 updated_at = excluded.updated_at",
                rusqlite::params![sender, i64::from(protected), updated_at],
            )
            .map_err(|error| format!("expéditeur protégé non enregistré : {error}"))?;
        Ok(())
    }

    /// Écrit un compteur d'usage : la valeur est le JSON du compteur, que le
    /// serveur ne relit pas encore (le tableau de bord viendra après).
    pub fn set_ai_stat(&self, key: &str, value: &str, updated_at: i64) -> Result<(), String> {
        self.conn()?
            .execute(
                "INSERT INTO ai_stats (key, value, updated_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, \
                 updated_at = excluded.updated_at",
                rusqlite::params![key, value, updated_at],
            )
            .map_err(|error| format!("compteur IA non enregistré : {error}"))?;
        Ok(())
    }

    /// Compteur persisté, `None` tant que rien ne l'a écrit. C'est la reprise que
    /// le tableau de bord lira ; aucune route ne s'en sert encore.
    pub fn ai_stat(&self, key: &str) -> Result<Option<String>, String> {
        self.conn()?
            .query_row("SELECT value FROM ai_stats WHERE key = ?1", [key], |row| {
                row.get::<_, String>(0)
            })
            .optional()
            .map_err(|error| format!("compteur IA illisible : {error}"))
    }

    /// Purge les états et sessions périmés ; rend le nombre de lignes effacées,
    /// utile aux journaux d'exploitation. Appelée à chaque tentative de
    /// connexion : la table ne grossit que si personne ne se connecte, et elle
    /// reste alors minuscule.
    pub fn purge_expired(&self, now: i64) -> Result<usize, String> {
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|error| format!("transaction de purge de server.db : {error}"))?;
        let states = tx
            .execute("DELETE FROM oidc_states WHERE expires_at <= ?1", [now])
            .map_err(|error| format!("purge des états OIDC : {error}"))?;
        let sessions = tx
            .execute("DELETE FROM web_sessions WHERE expires_at <= ?1", [now])
            .map_err(|error| format!("purge des sessions : {error}"))?;
        let codes = tx
            .execute("DELETE FROM pairing_codes WHERE expires_at <= ?1", [now])
            .map_err(|error| format!("purge des codes d'appairage : {error}"))?;
        tx.commit()
            .map_err(|error| format!("purge de server.db : {error}"))?;
        Ok(states + sessions + codes)
    }

    /// Purge les caches IA dont l'entrée n'a pas été touchée depuis `ttl`
    /// millisecondes : extractions, résumés, analyses et descriptions. Les choix
    /// humains (nettoyage, expéditeurs protégés) et les compteurs ne vieillissent
    /// pas de la même façon, ils restent. Rend le nombre de lignes effacées.
    pub fn purge_ai_caches(&self, now: i64, ttl: i64) -> Result<usize, String> {
        let threshold = now - ttl;
        let mut conn = self.conn()?;
        let tx = conn
            .transaction()
            .map_err(|error| format!("transaction de purge des caches IA : {error}"))?;
        let mut purged = 0;
        for (table, label) in [
            ("analyse_cache", "analyses en cache"),
            ("llm_extractions", "extractions LLM"),
            ("descriptions", "descriptions"),
            ("summaries", "résumés"),
        ] {
            purged += tx
                .execute(
                    &format!("DELETE FROM {table} WHERE updated_at < ?1"),
                    [threshold],
                )
                .map_err(|error| format!("purge des {label} : {error}"))?;
        }
        tx.commit()
            .map_err(|error| format!("validation de la purge des caches IA : {error}"))?;
        Ok(purged)
    }

    fn conn(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.conn
            .lock()
            .map_err(|_| "verrou de server.db empoisonné".to_string())
    }
}

fn device_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Device> {
    Ok(Device {
        id: row.get(0)?,
        name: row.get(1)?,
        kind: row.get(2)?,
        created_at: row.get(3)?,
        last_seen_at: row.get(4)?,
        revoked_at: row.get(5)?,
        push_topic: row.get(6)?,
    })
}

fn suggestion_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SuggestionRow> {
    Ok(SuggestionRow {
        payload: row.get(0)?,
        status: row.get(1)?,
        task_id: row.get(2)?,
    })
}

/// Implémentation SQLite du cache d'extractions LLM (best-effort : une erreur est
/// journalisée sans faire échouer le résumé).
impl LlmExtractionStore for ServerDb {
    fn get(&self, mail_key: &str) -> Option<LlmExtraction> {
        match self.llm_extraction(mail_key) {
            Ok(entry) => entry,
            Err(error) => {
                tracing::warn!(%error, "extraction LLM ignorée");
                None
            }
        }
    }

    fn put_all(&self, entries: &[LlmExtraction]) {
        if let Err(error) = self.put_llm_extractions(entries) {
            tracing::warn!(%error, "extractions LLM non enregistrées");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{ServerDb, MIGRATIONS};
    use crate::ai::types::{LlmExtraction, LlmExtractionStore};

    fn version(db: &ServerDb) -> i64 {
        db.conn()
            .expect("verrou")
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .expect("version")
    }

    fn has_events_table(db: &ServerDb) -> bool {
        has_table(db, "server_events")
    }

    fn has_table(db: &ServerDb, name: &str) -> bool {
        db.conn()
            .expect("verrou")
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [name],
                |row| row.get::<_, i64>(0),
            )
            .expect("table")
            == 1
    }

    #[test]
    fn la_base_d_auth_arrive_avec_les_migrations() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(has_table(&db, "oidc_states"));
        assert!(has_table(&db, "web_sessions"));
    }

    #[test]
    fn un_etat_oidc_ne_sert_qu_une_fois() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_oidc_state("state-1", "nonce", "verifier", 1_000, 1_600)
            .expect("insertion");
        let pending = db
            .take_oidc_state("state-1", 1_001)
            .expect("lecture")
            .expect("état présent");
        assert_eq!(pending.nonce, "nonce");
        assert_eq!(pending.verifier, "verifier");
        assert!(db
            .take_oidc_state("state-1", 1_002)
            .expect("relecture")
            .is_none());
    }

    #[test]
    fn un_etat_oidc_perime_est_inconnu() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_oidc_state("state-2", "nonce", "verifier", 1_000, 1_600)
            .expect("insertion");
        assert!(db
            .take_oidc_state("state-2", 1_600)
            .expect("lecture")
            .is_none());
    }

    #[test]
    fn la_purge_retire_etats_et_sessions_perimes() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_oidc_state("vieux", "nonce", "verifier", 1_000, 1_100)
            .expect("état périmé");
        db.insert_oidc_state("frais", "nonce", "verifier", 1_000, 9_000)
            .expect("état valide");
        db.insert_session("hash-vieux", "sub", "a@exemple.fr", 1_000, 1_100)
            .expect("session périmée");
        db.insert_session("hash-frais", "sub", "a@exemple.fr", 1_000, 9_000)
            .expect("session valide");
        assert_eq!(db.purge_expired(2_000).expect("purge"), 2);
        assert!(db
            .take_oidc_state("frais", 2_000)
            .expect("lecture")
            .is_some());
        assert!(db.session("hash-frais", 2_000).expect("lecture").is_some());
        assert!(db.session("hash-vieux", 2_000).expect("lecture").is_none());
        assert_eq!(db.purge_expired(2_000).expect("purge idempotente"), 0);
    }

    #[test]
    fn une_session_se_lit_supprime_et_expire() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_session("hash", "sub-42", "roman@mail.lanro.eu", 1_000, 2_000)
            .expect("insertion");
        let session = db
            .session("hash", 1_999)
            .expect("lecture")
            .expect("session");
        assert_eq!(session.sub, "sub-42");
        assert_eq!(session.email, "roman@mail.lanro.eu");
        db.delete_session("hash").expect("suppression");
        assert!(db.session("hash", 1_999).expect("relecture").is_none());
    }

    fn appareil(db: &ServerDb, id: &str, name: &str, created_at: i64) {
        db.insert_device(id, name, "pc", &format!("hash-{id}"), created_at)
            .expect("appareil");
    }

    #[test]
    fn la_base_des_appareils_arrive_avec_les_migrations() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(has_table(&db, "devices"));
        assert!(has_table(&db, "pairing_codes"));
    }

    /// Le jeton ouvre l'API tant que l'appareil n'est pas révoqué, et la ligne
    /// reste lisible par identifiant après révocation.
    #[test]
    fn un_appareil_revoque_ferme_son_jeton() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        appareil(&db, "dev-1", "PC de Roman", 1_000);

        let device = db
            .device_by_token_hash("hash-dev-1")
            .expect("lecture")
            .expect("appareil");
        assert_eq!(device.id, "dev-1");
        assert_eq!(device.kind, "pc");
        assert_eq!(device.last_seen_at, 1_000);
        assert!(device.revoked_at.is_none());

        assert!(db.revoke_device("dev-1", 1_500).expect("révocation"));
        assert!(db
            .device_by_token_hash("hash-dev-1")
            .expect("relecture")
            .is_none());
        let revoked = db
            .device_by_id("dev-1")
            .expect("lecture")
            .expect("appareil conservé");
        assert_eq!(revoked.revoked_at, Some(1_500));
    }

    #[test]
    fn la_revocation_est_idempotente_et_un_inconnu_n_existe_pas() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        appareil(&db, "dev-1", "PC de Roman", 1_000);
        assert!(db.revoke_device("dev-1", 1_500).expect("révocation"));
        assert!(db.revoke_device("dev-1", 1_900).expect("seconde"));
        assert_eq!(
            db.device_by_id("dev-1")
                .expect("lecture")
                .expect("appareil")
                .revoked_at,
            Some(1_500),
            "la première date de révocation est conservée"
        );
        assert!(!db.revoke_device("inconnu", 1_500).expect("inconnu"));
    }

    #[test]
    fn les_appareils_se_lisent_du_plus_recent_au_plus_ancien() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        appareil(&db, "dev-1", "PC de Roman", 1_000);
        appareil(&db, "dev-2", "Téléphone", 2_000);
        let ids: Vec<String> = db
            .list_devices()
            .expect("liste")
            .into_iter()
            .map(|device| device.id)
            .collect();
        assert_eq!(ids, vec!["dev-2", "dev-1"]);
    }

    #[test]
    fn la_derniere_activite_s_ecrit() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        appareil(&db, "dev-1", "PC de Roman", 1_000);
        db.touch_device_last_seen("dev-1", 1_700).expect("écriture");
        assert_eq!(
            db.device_by_id("dev-1")
                .expect("lecture")
                .expect("appareil")
                .last_seen_at,
            1_700
        );
    }

    #[test]
    fn un_code_d_appairage_ne_sert_qu_une_fois() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_pairing_code("hash-code", 1_000, 1_180)
            .expect("code");
        assert!(db.take_pairing_code("hash-code", 1_100).expect("échange"));
        assert!(!db.take_pairing_code("hash-code", 1_101).expect("rééchange"));
    }

    #[test]
    fn un_echec_d_insertion_ne_brule_pas_le_code() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_pairing_code("hash-code", 1_000, 1_180)
            .expect("code");
        appareil(&db, "dev-1", "PC", 1_000);
        assert!(db
            .redeem_pairing_code("hash-code", 1_100, "dev-1", "PC", "pc", "hash-autre")
            .is_err());
        assert!(db
            .redeem_pairing_code(
                "hash-code",
                1_100,
                "dev-2",
                "Téléphone",
                "android",
                "hash-dev-2"
            )
            .expect("échange"));
        assert!(!db
            .redeem_pairing_code(
                "hash-code",
                1_101,
                "dev-3",
                "Tablette",
                "android",
                "hash-dev-3"
            )
            .expect("rééchange"));
    }

    #[test]
    fn un_code_d_appairage_perime_est_inconnu() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_pairing_code("hash-code", 1_000, 1_180)
            .expect("code");
        assert!(!db.take_pairing_code("hash-code", 1_180).expect("échange"));
        assert!(!db.take_pairing_code("hash-absent", 1_100).expect("échange"));
    }

    #[test]
    fn la_purge_retire_les_codes_d_appairage_perimes() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_pairing_code("hash-vieux", 1_000, 1_100)
            .expect("code périmé");
        db.insert_pairing_code("hash-frais", 1_000, 9_000)
            .expect("code valide");
        assert_eq!(db.purge_expired(2_000).expect("purge"), 1);
        assert!(db.take_pairing_code("hash-frais", 2_000).expect("échange"));
        assert_eq!(db.purge_expired(2_000).expect("purge idempotente"), 0);
    }

    #[test]
    fn une_base_neuve_arrive_a_la_derniere_version() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert_eq!(version(&db), MIGRATIONS.len() as i64);
        assert!(has_events_table(&db));
    }

    #[test]
    fn la_base_de_la_phase_3_arrive_avec_les_migrations() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        for table in [
            "planning_tasks",
            "planning_suggestions",
            "server_prefs",
            "external_calendar_cache",
        ] {
            assert!(has_table(&db, table), "table {table} absente");
        }
    }

    #[test]
    fn la_base_de_la_phase_5_garde_les_rendez_vous() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(
            has_table(&db, "planning_events"),
            "table planning_events absente"
        );
    }

    #[test]
    fn les_rendez_vous_se_relisent_du_plus_recemment_ecrit_au_plus_ancien() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.upsert_planning_event("evt-1", r#"{"id":"evt-1"}"#, 1_000)
            .expect("rendez-vous 1");
        db.upsert_planning_event("evt-2", r#"{"id":"evt-2"}"#, 2_000)
            .expect("rendez-vous 2");
        db.upsert_planning_event("evt-1", r#"{"id":"evt-1","title":"revu"}"#, 3_000)
            .expect("récriture");
        let payloads: Vec<String> = db
            .planning_events()
            .expect("liste")
            .into_iter()
            .map(|row| row.payload)
            .collect();
        assert_eq!(
            payloads,
            vec![r#"{"id":"evt-1","title":"revu"}"#, r#"{"id":"evt-2"}"#,],
            "la réécriture remonte la ligne et ne la duplique pas"
        );
        assert!(db.delete_planning_event("evt-2").expect("suppression"));
        assert!(!db.delete_planning_event("evt-2").expect("seconde"));
        assert_eq!(db.planning_events().expect("liste").len(), 1);
    }

    #[test]
    fn les_taches_se_relisent_de_la_plus_recemment_ecrite_a_la_plus_ancienne() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.upsert_planning_task("ts:1", r#"{"id":"ts:1"}"#, "todo", 1_000)
            .expect("tâche 1");
        db.upsert_planning_task("ts:2", r#"{"id":"ts:2"}"#, "doing", 2_000)
            .expect("tâche 2");
        let payloads: Vec<String> = db
            .planning_tasks()
            .expect("liste")
            .into_iter()
            .map(|row| row.payload)
            .collect();
        assert_eq!(payloads, vec!["{\"id\":\"ts:2\"}", "{\"id\":\"ts:1\"}"]);
        assert!(db.delete_planning_task("ts:2").expect("suppression"));
        assert!(!db.delete_planning_task("ts:2").expect("seconde"));
        assert_eq!(db.planning_tasks().expect("liste").len(), 1);
    }

    #[test]
    fn une_tache_ecrasee_garde_son_identifiant_et_son_etat() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.upsert_planning_task("ts:1", r#"{"state":"todo"}"#, "todo", 1_000)
            .expect("écriture");
        db.upsert_planning_task("ts:1", r#"{"state":"done"}"#, "done", 2_000)
            .expect("récriture");
        let tasks = db.planning_tasks().expect("liste");
        assert_eq!(tasks.len(), 1, "un upsert ne duplique pas la ligne");
        assert_eq!(tasks[0].payload, r#"{"state":"done"}"#);
    }

    /// Accepter écrit la tâche **et** le statut ensemble : la suggestion devient
    /// la seule trace de ce qui a été promu.
    #[test]
    fn accepter_ecrit_la_suggestion_et_la_tache_ensemble() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_planning_suggestion("sg:abc", r#"{"id":"sg:abc"}"#, None, Some(10), 1_000)
            .expect("suggestion");
        assert!(db
            .accept_suggestion("sg:abc", "ts:abc", r#"{"id":"ts:abc"}"#, "todo", 2_000)
            .expect("acceptation"));
        let suggestion = db
            .planning_suggestion("sg:abc")
            .expect("lecture")
            .expect("suggestion présente");
        assert_eq!(suggestion.status, "accepted");
        assert_eq!(suggestion.task_id.as_deref(), Some("ts:abc"));
        assert_eq!(db.planning_tasks().expect("tâches").len(), 1);
        // Une suggestion inconnue n'écrit rien : la transaction ne laisse pas de
        // tâche orpheline.
        assert!(!db
            .accept_suggestion("sg:absent", "ts:absent", "{}", "todo", 3_000)
            .expect("refus"));
        assert_eq!(db.planning_tasks().expect("tâches").len(), 1);
    }

    /// Défaire une promotion retire la tâche et remet la suggestion en attente.
    #[test]
    fn depromouvoir_retire_la_tache_et_remet_la_suggestion_en_attente() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_planning_suggestion("sg:abc", r#"{"id":"sg:abc"}"#, None, Some(10), 1_000)
            .expect("suggestion");
        db.accept_suggestion("sg:abc", "ts:abc", r#"{"id":"ts:abc"}"#, "todo", 2_000)
            .expect("acceptation");
        assert!(db
            .unpromote_suggestion("sg:abc", 3_000)
            .expect("dépromotion"));
        let suggestion = db
            .planning_suggestion("sg:abc")
            .expect("lecture")
            .expect("suggestion présente");
        assert_eq!(suggestion.status, "pending");
        assert!(suggestion.task_id.is_none());
        assert!(db.planning_tasks().expect("tâches").is_empty());
        assert!(!db.unpromote_suggestion("sg:absent", 3_000).expect("refus"));
    }

    /// La tâche supprimée est celle que l'acceptation a réellement stockée,
    /// même quand son identifiant ne se déduit pas de celui de la suggestion.
    #[test]
    fn depromouvoir_supprime_la_tache_reellement_stockee() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_planning_suggestion("sg:abc", r#"{"id":"sg:abc"}"#, None, Some(10), 1_000)
            .expect("suggestion");
        db.accept_suggestion("sg:abc", "ts:perso", r#"{"id":"ts:perso"}"#, "todo", 2_000)
            .expect("acceptation");
        assert!(db
            .unpromote_suggestion("sg:abc", 3_000)
            .expect("dépromotion"));
        assert!(db.planning_tasks().expect("tâches").is_empty());
    }

    /// Rejeter une suggestion déjà acceptée ne doit ni changer son statut ni
    /// effacer le lien vers la tâche promue.
    #[test]
    fn ecarter_une_suggestion_acceptee_ne_perd_pas_sa_tache() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_planning_suggestion("sg:abc", r#"{"id":"sg:abc"}"#, None, Some(10), 1_000)
            .expect("suggestion");
        db.accept_suggestion("sg:abc", "ts:abc", r#"{"id":"ts:abc"}"#, "todo", 2_000)
            .expect("acceptation");
        assert!(!db
            .set_suggestion_status("sg:abc", "dismissed", 3_000)
            .expect("refus"));
        let suggestion = db
            .planning_suggestion("sg:abc")
            .expect("lecture")
            .expect("suggestion présente");
        assert_eq!(suggestion.status, "accepted");
        assert_eq!(suggestion.task_id.as_deref(), Some("ts:abc"));
        assert_eq!(db.planning_tasks().expect("tâches").len(), 1);
    }

    #[test]
    fn une_suggestion_ne_se_remet_a_l_heure_que_si_elle_est_en_attente() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.insert_planning_suggestion("sg:abc", r#"{"timestamp":10}"#, None, Some(10), 1_000)
            .expect("suggestion");
        assert!(db
            .restamp_planning_suggestion("sg:abc", r#"{"timestamp":99}"#, 99, 2_000)
            .expect("remise à l'heure"));
        assert_eq!(
            db.planning_suggestion("sg:abc")
                .expect("lecture")
                .expect("suggestion")
                .payload,
            r#"{"timestamp":99}"#
        );
        db.set_suggestion_status("sg:abc", "dismissed", 3_000)
            .expect("écartée");
        assert!(!db
            .restamp_planning_suggestion("sg:abc", r#"{"timestamp":1}"#, 1, 4_000)
            .expect("refus"));
    }

    #[test]
    fn les_preferences_se_remplacent_et_absent_vaut_vide() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(db.prefs().expect("lecture").is_none());
        db.set_prefs(r#"{"theme":"sombre"}"#, 1_000)
            .expect("écriture");
        assert_eq!(
            db.prefs().expect("lecture").as_deref(),
            Some(r#"{"theme":"sombre"}"#)
        );
        db.set_prefs(r#"{"theme":"clair"}"#, 2_000)
            .expect("écrasement");
        assert_eq!(
            db.prefs().expect("lecture").as_deref(),
            Some(r#"{"theme":"clair"}"#)
        );
    }

    #[test]
    fn les_definitions_de_calendriers_se_remplacent_et_absent_vaut_vide() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(db.calendar_definitions().expect("lecture").is_none());
        db.set_calendar_definitions(r#"[{"id":"perso","name":"Perso","tone":1}]"#, 1_000)
            .expect("écriture");
        assert_eq!(
            db.calendar_definitions().expect("lecture").as_deref(),
            Some(r#"[{"id":"perso","name":"Perso","tone":1}]"#)
        );
        db.set_calendar_definitions("[]", 2_000)
            .expect("écrasement");
        assert_eq!(
            db.calendar_definitions().expect("lecture").as_deref(),
            Some("[]")
        );
        assert_eq!(
            db.prefs().expect("lecture des préférences"),
            None,
            "les définitions ont leur propre clé"
        );
    }

    #[test]
    fn le_cache_d_agenda_se_relit_par_source() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(db.agenda_cache().expect("lecture").is_empty());
        db.upsert_agenda_source("perso", "Perso", "caldav", "[]", 1_000)
            .expect("source");
        db.upsert_agenda_source("travail", "Travail", "google", "[]", 1_100)
            .expect("source");
        db.upsert_agenda_source("perso", "Perso", "caldav", "[1]", 2_000)
            .expect("écrasement");
        let cache = db.agenda_cache().expect("lecture");
        assert_eq!(cache.len(), 2, "une ligne par source");
        let perso = cache
            .iter()
            .find(|row| row.source_id == "perso")
            .expect("source perso");
        assert_eq!(perso.events, "[1]");
        assert_eq!(perso.refreshed_at, 2_000);
    }

    #[test]
    fn le_topic_de_reveil_suit_l_appareil_et_sa_revocation() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        appareil(&db, "dev-1", "Téléphone", 1_000);
        appareil(&db, "dev-2", "PC", 1_100);
        assert!(db
            .set_device_push_topic("dev-1", Some("lavande_topic-1"))
            .expect("inscription"));
        assert!(!db
            .set_device_push_topic("inconnu", Some("lavande_topic-2"))
            .expect("inconnu"));
        assert_eq!(
            db.device_by_id("dev-1")
                .expect("lecture")
                .expect("appareil")
                .push_topic
                .as_deref(),
            Some("lavande_topic-1")
        );
        assert_eq!(
            db.push_targets().expect("cibles"),
            vec![("dev-1".to_string(), "lavande_topic-1".to_string())],
            "un appareil sans topic ne se réveille pas"
        );
        db.revoke_device("dev-1", 2_000).expect("révocation");
        assert!(db.push_targets().expect("cibles").is_empty());
        assert!(db
            .set_device_push_topic("dev-1", None)
            .expect("désinscription"));
    }

    #[test]
    fn migrate_est_idempotente() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("première migration");
        db.migrate().expect("seconde migration");
        assert_eq!(version(&db), MIGRATIONS.len() as i64);
    }

    #[test]
    fn la_version_survit_a_la_reouverture() {
        let dir = tempfile::tempdir().expect("répertoire temporaire");
        let path = dir.path().join(super::SERVER_DB_FILE);
        ServerDb::open(&path)
            .expect("base")
            .migrate()
            .expect("migration");
        let reopened = ServerDb::open(&path).expect("réouverture");
        reopened.migrate().expect("migration après réouverture");
        assert_eq!(version(&reopened), MIGRATIONS.len() as i64);
        assert!(has_events_table(&reopened));
    }

    fn extraction(mail_key: &str, content_hash: &str, reason: Option<&str>) -> LlmExtraction {
        LlmExtraction {
            mail_key: mail_key.to_string(),
            message_id: Some(format!("<{mail_key}@x>")),
            content_hash: content_hash.to_string(),
            summary_reason: reason.map(str::to_string),
            summary_processed: Some(true),
            updated_at: 1_000,
            ..LlmExtraction::default()
        }
    }

    #[test]
    fn la_base_de_l_ia_arrive_avec_les_migrations() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        for table in [
            "llm_extractions",
            "summaries",
            "analyse_cache",
            "cleanup_reviews",
            "protected_senders",
            "ai_stats",
        ] {
            assert!(has_table(&db, table), "table {table} absente");
        }
    }

    #[test]
    fn les_extractions_se_relisent_par_cle_de_mail() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        let entry = extraction("perso:INBOX:7", "h1", Some("Valider la v3"));
        db.put_llm_extractions(std::slice::from_ref(&entry))
            .expect("écriture");
        let stored = db
            .llm_extraction("perso:INBOX:7")
            .expect("lecture")
            .expect("entrée présente");
        assert_eq!(stored, entry);
        assert!(db
            .llm_extraction("perso:INBOX:8")
            .expect("lecture")
            .is_none());
    }

    /// Une extraction ne survit pas à un contenu qui a changé : la ligne est
    /// remplacée avec la nouvelle empreinte, et l'ancienne raison de résumé
    /// disparaît avec elle.
    #[test]
    fn une_extraction_reecrite_avec_un_autre_contenu_perd_l_ancienne() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.put_llm_extractions(&[extraction("perso:INBOX:7", "h1", Some("Valider la v3"))])
            .expect("première écriture");
        db.put_llm_extractions(&[extraction("perso:INBOX:7", "h2", None)])
            .expect("seconde écriture");
        let stored = db
            .llm_extraction("perso:INBOX:7")
            .expect("lecture")
            .expect("entrée présente");
        assert_eq!(stored.content_hash, "h2");
        assert!(stored.summary_reason.is_none());
    }

    /// Le trait est le point d'entrée du résumé hybride : ce qu'il écrit doit se
    /// relire tel quel, lot compris.
    #[test]
    fn le_trait_d_extractions_ecrit_un_lot_et_le_relit() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        let entries = vec![
            extraction("perso:INBOX:1", "h1", Some("Une")),
            extraction("perso:INBOX:2", "h2", Some("Deux")),
        ];
        db.put_all(&entries);
        assert_eq!(
            db.get("perso:INBOX:1").map(|entry| entry.mail_key),
            Some("perso:INBOX:1".to_string())
        );
        assert_eq!(
            db.get("perso:INBOX:2").map(|entry| entry.mail_key),
            Some("perso:INBOX:2".to_string())
        );
        assert!(db.get("perso:INBOX:3").is_none());
    }

    #[test]
    fn un_resume_se_relit_avec_sa_signature_et_se_remplace() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(db.summary("perso", "morning").expect("lecture").is_none());
        db.put_summary("perso", "morning", "2-abc", r#"{"headline":"Un"}"#, 1_000)
            .expect("écriture");
        let stored = db
            .summary("perso", "morning")
            .expect("lecture")
            .expect("résumé présent");
        assert_eq!(stored.signature, "2-abc");
        assert_eq!(stored.updated_at, 1_000);
        db.put_summary("perso", "morning", "3-xyz", r#"{"headline":"Deux"}"#, 2_000)
            .expect("récriture");
        let rewritten = db
            .summary("perso", "morning")
            .expect("lecture")
            .expect("résumé présent");
        assert_eq!(rewritten.signature, "3-xyz");
        assert_eq!(rewritten.payload, r#"{"headline":"Deux"}"#);
        assert_eq!(rewritten.updated_at, 2_000);
        assert!(db.summary("all", "morning").expect("lecture").is_none());
    }

    #[test]
    fn une_analyse_se_relit_par_sa_cle() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(db
            .cached_analyse("perso:INBOX:7:abc")
            .expect("lecture")
            .is_none());
        db.put_cached_analyse("perso:INBOX:7:abc", r#"{"mailId":"x"}"#, 1_000)
            .expect("écriture");
        assert_eq!(
            db.cached_analyse("perso:INBOX:7:abc")
                .expect("lecture")
                .as_deref(),
            Some(r#"{"mailId":"x"}"#)
        );
    }

    #[test]
    fn les_choix_de_nettoyage_se_relisent_du_plus_recent_au_plus_ancien() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.put_cleanup_review("perso:INBOX:1", Some("<1@x>"), "kept", 1_000)
            .expect("choix 1");
        db.put_cleanup_review("perso:INBOX:2", None, "trashed", 2_000)
            .expect("choix 2");
        let reviews = db.cleanup_reviews().expect("liste");
        assert_eq!(reviews.len(), 2);
        assert_eq!(reviews[0].mail_key, "perso:INBOX:2");
        assert!(reviews[0].message_id.is_none());
        assert_eq!(reviews[0].action, "trashed");
        assert_eq!(reviews[1].reviewed_at, 1_000);
        // Un second geste sur le même mail remplace le premier.
        db.put_cleanup_review("perso:INBOX:1", Some("<1@x>"), "archived", 3_000)
            .expect("récriture");
        let reviews = db.cleanup_reviews().expect("liste");
        assert_eq!(reviews.len(), 2);
        assert_eq!(reviews[0].mail_key, "perso:INBOX:1");
        assert_eq!(reviews[0].action, "archived");
    }

    #[test]
    fn un_choix_de_nettoyage_se_supprime_et_un_inconnu_rend_faux() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.put_cleanup_review("perso:INBOX:1", None, "kept", 1_000)
            .expect("choix");
        assert!(db
            .delete_cleanup_review("perso:INBOX:1")
            .expect("suppression"));
        assert!(!db.delete_cleanup_review("perso:INBOX:1").expect("seconde"));
        assert!(db.cleanup_reviews().expect("liste").is_empty());
    }

    #[test]
    fn un_expediteur_protege_se_liste_tant_qu_il_l_est() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        db.set_sender_protected("banque@example.com", true, 1_000)
            .expect("protection");
        db.set_sender_protected("ami@example.com", true, 1_000)
            .expect("protection");
        assert_eq!(
            db.protected_senders().expect("liste"),
            vec![
                "ami@example.com".to_string(),
                "banque@example.com".to_string()
            ]
        );
        db.set_sender_protected("ami@example.com", false, 2_000)
            .expect("déprotection");
        assert_eq!(
            db.protected_senders().expect("liste"),
            vec!["banque@example.com".to_string()]
        );
    }

    #[test]
    fn une_description_se_relit_avec_l_empreinte_de_son_contenu() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(db.description("perso:INBOX:1").expect("lecture").is_none());
        db.put_description("perso:INBOX:1", "Valider la v3.", "h1", 1_000)
            .expect("écriture");
        let row = db
            .description("perso:INBOX:1")
            .expect("lecture")
            .expect("description");
        assert_eq!(row.phrase, "Valider la v3.");
        assert_eq!(row.content_hash, "h1");
        db.put_description("perso:INBOX:1", "Relire le devis.", "h2", 2_000)
            .expect("récriture");
        let row = db
            .description("perso:INBOX:1")
            .expect("lecture")
            .expect("description");
        assert_eq!(row.phrase, "Relire le devis.");
        assert_eq!(row.content_hash, "h2");
    }

    #[test]
    fn la_purge_des_caches_ia_ne_touche_que_les_entrees_perimees() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        let ttl = 30 * 24 * 3_600_000;
        let now = 100 * 24 * 3_600_000_i64;
        let stale = now - ttl - 1;
        for (updated_at, suffix) in [(stale, "vieux"), (now, "frais")] {
            db.put_cached_analyse(&format!("analyse-{suffix}"), "{}", updated_at)
                .expect("analyse");
            db.put_summary(suffix, "morning", "sig", "{}", updated_at)
                .expect("résumé");
            db.put_description(&format!("desc-{suffix}"), "Phrase.", "h", updated_at)
                .expect("description");
            db.put_llm_extractions(&[LlmExtraction {
                mail_key: format!("extraction-{suffix}"),
                content_hash: "h".to_string(),
                updated_at,
                ..LlmExtraction::default()
            }])
            .expect("extraction");
        }
        assert_eq!(db.purge_ai_caches(now, ttl).expect("purge"), 4);
        assert!(db
            .cached_analyse("analyse-vieux")
            .expect("lecture")
            .is_none());
        assert!(db
            .cached_analyse("analyse-frais")
            .expect("lecture")
            .is_some());
        assert!(db.summary("vieux", "morning").expect("lecture").is_none());
        assert!(db.summary("frais", "morning").expect("lecture").is_some());
        assert!(db.description("desc-vieux").expect("lecture").is_none());
        assert!(db.description("desc-frais").expect("lecture").is_some());
        assert!(db
            .llm_extraction("extraction-vieux")
            .expect("lecture")
            .is_none());
        assert!(db
            .llm_extraction("extraction-frais")
            .expect("lecture")
            .is_some());
        assert_eq!(db.purge_ai_caches(now, ttl).expect("purge idempotente"), 0);
    }

    #[test]
    fn un_compteur_d_ia_s_ecrit_et_se_remplace() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert!(db.ai_stat("llm_usage").expect("lecture").is_none());
        db.set_ai_stat("llm_usage", r#"{"prompt":1}"#, 1_000)
            .expect("écriture");
        db.set_ai_stat("llm_usage", r#"{"prompt":2}"#, 2_000)
            .expect("récriture");
        assert_eq!(
            db.ai_stat("llm_usage").expect("lecture").as_deref(),
            Some(r#"{"prompt":2}"#)
        );
    }
}
