-- Appareils et appairage (plan §5, Phase 2b) : un jeton par client natif, et le
-- code court qui autorise son émission.
--
-- `devices` ne garde que le condensat SHA-256 du jeton `lvd_…` : une copie de
-- `server.db` n'ouvre aucun client. `revoked_at` marque la révocation sans
-- effacer la ligne, sinon la liste des appareils perdrait la trace de ce qui a
-- été appairé et de quand il a cessé de l'être.
CREATE TABLE devices (
    id           TEXT PRIMARY KEY,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    created_at   INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    revoked_at   INTEGER
);

-- Un code d'appairage vit trois minutes et ne sert qu'une fois : la ligne est
-- supprimée dès qu'elle est consommée, `expires_at` couvre le cas où personne ne
-- la consomme. Le code lui-même n'est jamais écrit, seul son condensat.
CREATE TABLE pairing_codes (
    code_hash  TEXT PRIMARY KEY,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
