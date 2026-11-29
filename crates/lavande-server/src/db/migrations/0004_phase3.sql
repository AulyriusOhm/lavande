-- Phase 3 (plan §6, §7) : ce que le serveur centralise pour les clients — la
-- planification, les préférences et le dernier état connu des agendas externes
-- — plus le topic de réveil push de chaque appareil.
--
-- `planning_tasks` et `planning_suggestions` gardent le JSON du client tel
-- quel : la forme d'une tâche est celle de l'interface, elle change avec elle,
-- et une colonne par champ imposerait une migration de `server.db` à chaque
-- réglage ajouté côté front. Seuls `state` et `status` sortent en colonne, parce
-- que le serveur les valide et les interroge ; `updated_at` date la dernière
-- écriture, c'est l'ordre dans lequel la liste se relit.
CREATE TABLE planning_tasks (
    id         TEXT PRIMARY KEY,
    payload    TEXT NOT NULL,
    state      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE planning_suggestions (
    id         TEXT PRIMARY KEY,
    payload    TEXT NOT NULL,
    status     TEXT NOT NULL,
    task_id    TEXT,
    timestamp  INTEGER,
    updated_at INTEGER NOT NULL
);

-- Préférences du compte : un document JSON, schéma libre. Le partage
-- « préférences serveur / préférences de l'appareil » est une décision du
-- client : le serveur n'a rien à connaître des clés, et une préférence ajoutée
-- dans l'interface n'a pas à migrer cette base.
CREATE TABLE server_prefs (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

-- Dernier état connu d'un agenda externe, une ligne par source (CalDAV, Google,
-- une entrée par calendrier Google). C'est ce que lit le widget sans réseau, et
-- ce qu'une source en échec ne doit pas écraser : la ligne survit au rafraîchis-
-- sement raté, avec sa date, pour que le client sache qu'il lit du cache.
CREATE TABLE external_calendar_cache (
    source_id    TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL,
    events       TEXT NOT NULL,
    refreshed_at INTEGER NOT NULL
);

-- Topic ntfy de réveil : NULL = appareil sans push (PC, Webmail, appareil muet).
-- Le topic est un aléa propre à l'appareil, jamais partagé entre deux clients,
-- ce qui permet de le révoquer en même temps que le jeton.
ALTER TABLE devices ADD COLUMN push_topic TEXT;
