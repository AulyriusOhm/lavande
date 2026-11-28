-- Authentification du Webmail (plan §5) : l'état OIDC d'un aller-retour
-- navigateur, et les sessions ouvertes après vérification de l'identité.
--
-- `oidc_states` porte le `state`, le `nonce` et le vérificateur PKCE le temps du
-- flux : les garder en base plutôt qu'en mémoire survit à un redémarrage du
-- serveur entre `/auth/login` et `/auth/callback`, et la ligne est supprimée dès
-- la première lecture (usage unique). `web_sessions` ne contient que le
-- condensat SHA-256 du cookie : une copie de `server.db` n'ouvre aucune session.
CREATE TABLE oidc_states (
    state      TEXT PRIMARY KEY,
    nonce      TEXT NOT NULL,
    verifier   TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);

CREATE TABLE web_sessions (
    token_hash TEXT PRIMARY KEY,
    sub        TEXT NOT NULL,
    email      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
);
