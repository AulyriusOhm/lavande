-- Phase 4c-2 : la description d'un mail en une phrase, écrite par le worker de
-- fond et relue par `/api/ai/description`. `content_hash` est l'empreinte de
-- l'expéditeur, de l'objet et de l'aperçu : une phrase dont l'empreinte ne
-- correspond plus au mail du moment n'est jamais servie, et la route en redemande
-- une au modèle.
CREATE TABLE descriptions (
    mail_key     TEXT PRIMARY KEY,
    phrase       TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    updated_at   INTEGER NOT NULL
);
