-- Phase 5 : les rendez-vous de la planification, que le moteur CRDT portait
-- jusqu'ici (kind `event`). Même forme que `planning_tasks` : le serveur garde le
-- JSON du client tel quel et ne relit que l'identifiant et la date d'écriture.
-- L'agenda externe (CalDAV, Google) reste dans `external_calendar_cache` : ici
-- ce sont les rendez-vous que l'utilisateur crée et modifie dans l'application.
CREATE TABLE planning_events (
    id         TEXT PRIMARY KEY,
    payload    TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
