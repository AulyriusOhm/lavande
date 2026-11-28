-- Journal glissant des événements serveur : le SSE unifié (Phase 2) s'en sert
-- pour rejouer ce que le client a manqué, grâce au `Last-Event-ID` qu'il
-- renvoie. `seq` est monotone et ne recule jamais, même après purge.
CREATE TABLE server_events (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    kind       TEXT NOT NULL,
    payload    TEXT NOT NULL,
    created_at INTEGER NOT NULL
);
