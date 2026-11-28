//! `server.db` : l'état propre au serveur (événements, puis sessions,
//! appareils, planification et caches IA des phases suivantes).
//!
//! Base séparée de `mail.db` parce que les deux n'ont ni la même durée de vie
//! ni le même coût de reprise : `mail.db` se reconstruit en resynchronisant
//! IMAP, `server.db` porte des états qu'aucun serveur distant ne rendrait.

use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension};

pub const SERVER_DB_FILE: &str = "server.db";

/// Migrations embarquées, dans l'ordre : l'indice + 1 est la version que
/// `PRAGMA user_version` doit atteindre. Une phase suivante ajoute son fichier
/// à la fin, jamais ne réécrit un fichier déjà livré chez un exploitant.
const MIGRATIONS: &[&str] = &[
    include_str!("migrations/0001_events.sql"),
    include_str!("migrations/0002_auth.sql"),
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
        tx.commit()
            .map_err(|error| format!("purge de server.db : {error}"))?;
        Ok(states + sessions)
    }

    fn conn(&self) -> Result<MutexGuard<'_, Connection>, String> {
        self.conn
            .lock()
            .map_err(|_| "verrou de server.db empoisonné".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{ServerDb, MIGRATIONS};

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

    #[test]
    fn une_base_neuve_arrive_a_la_derniere_version() {
        let db = ServerDb::open_in_memory().expect("base");
        db.migrate().expect("migration");
        assert_eq!(version(&db), MIGRATIONS.len() as i64);
        assert!(has_events_table(&db));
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
}
