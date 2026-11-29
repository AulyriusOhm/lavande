//! `server.db` : l'état propre au serveur (événements, sessions, appareils et
//! appairage, puis planification et caches IA des phases suivantes).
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
    include_str!("migrations/0003_devices.sql"),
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

/// Appareil appairé (plan §5). `revoked_at` est `None` tant que le jeton ouvre
/// l'API : la ligne survit à la révocation pour que la liste des appareils dise
/// ce qui a été appairé, et pas seulement ce qui marche encore.
pub struct Device {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub created_at: i64,
    pub last_seen_at: i64,
    pub revoked_at: Option<i64>,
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
                "SELECT id, name, kind, created_at, last_seen_at, revoked_at FROM devices \
                 WHERE token_hash = ?1 AND revoked_at IS NULL",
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
                "SELECT id, name, kind, created_at, last_seen_at, revoked_at FROM devices \
                 WHERE id = ?1",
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
                "SELECT id, name, kind, created_at, last_seen_at, revoked_at FROM devices \
                 ORDER BY created_at DESC, id DESC",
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
    })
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
