//! `server.db` : l'état propre au serveur (événements, puis sessions,
//! appareils, planification et caches IA des phases suivantes).
//!
//! Base séparée de `mail.db` parce que les deux n'ont ni la même durée de vie
//! ni le même coût de reprise : `mail.db` se reconstruit en resynchronisant
//! IMAP, `server.db` porte des états qu'aucun serveur distant ne rendrait.

use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;

use rusqlite::Connection;

pub const SERVER_DB_FILE: &str = "server.db";

/// Migrations embarquées, dans l'ordre : l'indice + 1 est la version que
/// `PRAGMA user_version` doit atteindre. Une phase suivante ajoute son fichier
/// à la fin, jamais ne réécrit un fichier déjà livré chez un exploitant.
const MIGRATIONS: &[&str] = &[include_str!("migrations/0001_events.sql")];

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
        db.conn()
            .expect("verrou")
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'server_events'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .expect("table")
            == 1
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
