-- Authentification locale intégrée (auto-hébergement sans SSO externe).
-- Mono-utilisateur : la contrainte `CHECK (id = 1)` garantit au plus un compte.
CREATE TABLE IF NOT EXISTS local_auth (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    email TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    totp_secret TEXT,
    totp_enabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
