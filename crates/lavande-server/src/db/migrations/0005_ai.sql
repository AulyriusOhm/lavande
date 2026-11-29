-- Phase 4c : ce que l'IA centralisée garde d'une passe à l'autre — les
-- extractions déjà payées au modèle, le dernier résumé de chaque période, les
-- analyses à la demande, les choix humains du mode Nettoyage, les expéditeurs
-- protégés et les compteurs d'usage.
--
-- Chaque `payload` est le JSON du moteur (`LlmExtraction`, `SummaryResult`,
-- `AnalyseResult`), tel que les clients le reçoivent : la forme d'un résultat
-- change avec l'interface, et une colonne par champ imposerait une migration de
-- `server.db` à chaque réglage ajouté. Les colonnes sorties — `content_hash`,
-- `signature`, `action`, `protected` — sont celles que le serveur compare ou
-- interroge pour décider de réutiliser une ligne.

-- Extraction LLM d'un mail, réutilisée tant que son contenu n'a pas bougé :
-- `content_hash` est l'empreinte de l'expéditeur, de l'objet et de l'aperçu. Une
-- extraction dont l'empreinte ne correspond plus est recalculée, jamais servie.
CREATE TABLE llm_extractions (
    mail_key     TEXT PRIMARY KEY,
    message_id   TEXT,
    content_hash TEXT NOT NULL,
    payload      TEXT NOT NULL,
    updated_at   INTEGER NOT NULL
);

-- Dernier résumé d'une période pour une portée (`all` ou un compte) : la
-- `signature` est celle du jeu de mails analysé, elle dit si le résumé est encore
-- valable sans relire un seul mail.
CREATE TABLE summaries (
    scope      TEXT NOT NULL,
    period     TEXT NOT NULL,
    signature  TEXT NOT NULL,
    payload    TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (scope, period)
);

-- Analyse à la demande d'un mail : la clé est celle du front
-- (`mailId:empreinte du contenu et des options`), donc deux analyses des mêmes
-- données se réutilisent et une modification du mail en produit une autre.
CREATE TABLE analyse_cache (
    key        TEXT PRIMARY KEY,
    payload    TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);

-- Choix humains du mode Nettoyage / Tinder : le même sur tous les appareils,
-- sinon un mail gardé sur le PC reviendrait dans la pile du téléphone.
CREATE TABLE cleanup_reviews (
    mail_key    TEXT PRIMARY KEY,
    message_id  TEXT,
    action      TEXT NOT NULL,
    reviewed_at INTEGER NOT NULL
);

-- Expéditeurs que l'utilisateur ne veut jamais voir supprimés : `protected`
-- vaut 0 ou 1 plutôt que d'effacer la ligne, pour garder la trace d'un
-- déprotège récent et la date de la dernière décision.
CREATE TABLE protected_senders (
    sender     TEXT PRIMARY KEY,
    protected  INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

-- Compteurs d'usage du modèle (jetons consommés), sous forme de JSON : ce qui
-- compte s'ajoute avec le produit, et une valeur par ligne aurait demandé une
-- migration à chaque nouveau compteur.
CREATE TABLE ai_stats (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    updated_at INTEGER NOT NULL
);
