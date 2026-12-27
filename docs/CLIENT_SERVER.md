# Plan d'architecture complet — Lavande Client–Serveur (Headless + Webmail)

> **Objectif** : Ajouter à Lavande un **mode Client–Serveur complet** (serveur auto-hébergé mono-utilisateur + Webmail intégré protégé par SSO Authentik) auquel les clients PC et Android se connectent pour déléguer le relevé des boîtes, la veille IDLE, les calendriers externes et l'ensemble des calculs IA — tout en **conservant intégralement le mode Client Classique** (autonome + `lavande-sync` E2EE).

---

## 1. Décisions d'architecture actées (28/11/2026)

| Axe | Décision retenue | Implication directe |
| --- | --- | --- |
| **Topologie** | **Mono-utilisateur** (`1 instance = 1 utilisateur`), dédié au mode serveur complet | Nouveau binaire `lavande-server` (crate workspace `crates/lavande-server`) réutilisant `mail-core` + `mail-api`. `server/` (`lavande-sync` E2EE) reste intact et indépendant dans le dépôt pour les utilisateurs du mode client classique. |
| **Hébergement & domaine** | **CT 150 (`192.168.5.180`)**, **`https://lavande.int.lanro.eu`** | Cohabitation temporaire avec `synchrolavande.int.lanro.eu`, réutilisation du nginx et du wildcard Let's Encrypt `*.int.lanro.eu` existants, puis arrêt/nettoyage de `lavande-sync` + PostgreSQL sur CT 150 une fois la migration validée. |
| **Authentification** | **Hybride OIDC (Authentik) + Jetons d'appareil révocables** | Webmail protégé par OIDC/Authentik + cookie `HttpOnly`. Clients PC & Android authentifiés par OIDC (PKCE) ou appairage rapide (QR / code 6 car.) délivrant un `device_token` révocable par appareil. |
| **Hors-ligne, cache & push** | **Approche progressive + UnifiedPush / ntfy dès la v1** | **v1 (Phases 1–6)** : Thin client connecté au serveur + SSE temps réel + notifications push Android instantanées (**UnifiedPush / ntfy** par wake-up ping sans fuite de contenu + repli WorkManager `/api/widget/summary`). **Phase 7** : cache local lecture + file d'actions optimiste (outbox sans rollback). |
| **PGP** | **PGP sur le serveur auto-hébergé (opt-in)** | Les clés privées PGP vivent dans le même coffre chiffré XChaCha20-Poly1305 serveur que les mots de passe IMAP/OAuth (désactivable par compte via l'interrupteur PGP existant). Le Webmail et tous les clients déchiffrent sans copier de clés. |
| **Coexistence** | **Mode classique 100 % préservé** | Chaque client PC/Android choisit `local` (comportement actuel) ou `remote` (connecté au serveur). En mode `remote`, le démon IMAP local n'est pas lancé (0 socket IMAP, 0 CPU/batterie gaspillée). |

---

## 2. Vue d'ensemble des deux modes

```mermaid
flowchart TB
    subgraph Classic["Mode Client Classique (inchangé)"]
        PC1["PC Tauri (local)"] --> D1["lavande-maild embarqué\n127.0.0.1:8790"]
        AND1["Android Tauri (local)"] --> D2["lavande-maild embarqué\n127.0.0.1:8790"]
        D1 --> IMAP1["IMAP / SMTP / CalDAV / IA"]
        D2 --> IMAP1
        PC1 -. "E2EE (planif/agenda/ai)" .-> SYNC["lavande-sync\n(PostgreSQL)"]
        AND1 -. "E2EE (planif/agenda/ai)" .-> SYNC
    end

    subgraph ClientServer["Mode Client–Serveur (Nouveau)"]
        WEB["Navigateur\n(Webmail SPA)"] -->|"HTTPS + Cookie OIDC"| NGINX["Reverse Proxy Nginx\n(TLS *.int.lanro.eu)"]
        PC2["PC Tauri\n(mode remote)"] -->|"HTTPS + Bearer Device Token\n+ SSE fetch"| NGINX
        AND2["Android Tauri + Widget\n(mode remote)"] -->|"HTTPS + Bearer Device Token\n+ SSE / UnifiedPush / WorkManager"| NGINX

        NGINX <-->|"OIDC / JWKS"| AUTH["Authentik SSO"]
        NGINX --> SRV["lavande-server\n(binaire Rust unique)"]

        subgraph Core["lavande-server (24/7)"]
            API["Routeur HTTP + SSE\n(mail-api + routes serveur + Webmail dist/)"]
            W_MAIL["Workers Mail\n(IDLE multi-comptes + sync dossiers + CardDAV)"]
            W_CAL["Worker Agenda\n(CalDAV / Google / ICS)"]
            W_AI["Workers IA\n(Système 1 Décision + Système 2 LLM:\nrésumés, tâches, RDV, descriptions)"]
            DB_MAIL[("mail.db\n(SQLite WAL + FTS5)")]
            DB_SRV[("server.db\n(SQLite WAL: auth, planif,\nagenda, préfs, résumés)")]
            VAULT[("secrets.enc\n(XChaCha20-Poly1305\n+ LoadCredential)")]
        end

        SRV --> API
        API --> DB_MAIL
        API --> DB_SRV
        W_MAIL --> DB_MAIL
        W_CAL --> DB_SRV
        W_AI --> DB_MAIL
        W_AI --> DB_SRV
        W_MAIL --> VAULT
        W_AI --> VAULT
        W_MAIL --> EXT["IMAP / SMTP / Zimbra / OAuth2"]
        W_CAL --> EXTCAL["CalDAV / Google Calendar / ICS"]
        W_AI --> EXTAI["Modèle Décision + LLM (OpenAI/Copilot/Custom)"]
    end
```

---

## 3. Inventaire : ce qui reste vs ce qui bascule côté serveur

| Domaine | État actuel (mode classique) | État cible (mode serveur) |
| --- | --- | --- |
| **IMAP / SMTP / MIME / FTS5 / Zimbra / PGP** | `crates/mail-api` embarqué sur chaque client (`mail.db` local) | **100 % sur `lavande-server`** (une seule connexion IDLE par compte, un seul index FTS5) |
| **Veille IMAP IDLE & dossiers** | IDLE sur `INBOX` uniquement tant que l'app est ouverte (`events.rs`) | **IDLE permanent 24/7** sur `INBOX` (+ dossiers critiques) + **sync douce périodique** (10–15 min) des autres `synced_folders` + CardDAV |
| **Calendriers externes (CalDAV / Google / ICS)** | Rafraîchis par le front quand l'app tourne | **Worker serveur périodique** + cache dans `server.db` ⇒ affichage instantané + disponible pour détection de conflits IA |
| **Modèle de décision (Système 1)** | `crates/mail-api/src/decision.rs` sur chaque client + synchro E2EE vers mobile | **Worker serveur** sur tous les dossiers `ai_folders` + rattrapage au démarrage ; clé API uniquement dans `secrets.enc` serveur |
| **LLM (Système 2 : OpenAI / Custom / Copilot)** | Copilot via démon ; OpenAI/Custom en direct depuis le front avec `apiKey` en `localStorage` (`src/lib/llm.ts`) | **Tous les providers passent par `/api/ai/chat` serveur** ; clé API dans `secrets.enc` serveur, **jamais exposée aux clients** |
| **Résumé périodique (matin/midi/soir/glissant)** | Calculé côté front (`src/lib/summary.ts`), caché dans `localStorage` | **Pré-calculé côté serveur** (scheduler + invalidation sur nouveaux mails pertinents), stocké dans `server.db` ⇒ **1 seul appel LLM**, affichage 0 ms |
| **Suggestions IA (tâches & RDV) + Descriptions rapides** | Calculés par chaque front (`summary.ts`, `description-llm.ts`), cachés dans IndexedDB (`decision-db.ts`) | **Calculés une fois côté serveur** dès qu'un mail franchit les seuils Système 1 (`has_task`, `has_event`), persistés et poussés en SSE |
| **Analyse d'un mail & Assist rédaction** | Calculés côté front (`src/lib/analyse.ts`, `assist.ts`) | **Endpoints serveur** `/api/ai/analyse` et `/api/ai/assist` utilisant agenda + contexte équipe serveur + cache partagé |
| **Statistiques IA (tokens, coût, énergie)** | `localStorage` (`ai-stats.ts`) + agrégation E2EE | **Table `ai_usage_daily` sur le serveur**, source unique tous clients confondus |
| **Planification (Kanban, suggestions, agenda natif)** | `localStorage` (`lavande.sync.v1`) + `lavande-sync` E2EE (`planning-store.tsx`) | **Source de vérité directe dans `server.db`** (REST `/api/planning/*`, `/api/calendar/events/*`) + diffusion temps réel SSE |
| **Nettoyage / Tinder (`cleanup_reviews`, `protected_senders`)** | IndexedDB local (`src/lib/decision-db.ts`) | **Tables SQLite dans `server.db`**, synchronisées automatiquement entre PC, Android et Webmail |
| **Préférences (`src/lib/prefs.tsx`)** | Tout en `localStorage` | **Scindées en 2 couches** : préfs métier/compte sur le serveur (`GET/PATCH /api/prefs`) ; préfs UI/appareil en local |
| **Widget Android & notifications (app fermée)** | JNI `sync_bridge.rs` ouvre `mail.db` + IMAP direct | **Push instantané UnifiedPush / ntfy** (wake-up ping sans données sensibles) déclenchant immédiatement `GET {serverUrl}/api/widget/summary` (< 2 s, idéal pour TOTP & urgents) + repli WorkManager périodique (zéro IMAP sur téléphone) |
| **MCP (PC uniquement)** | Local sur PC Tauri | Conservé sur PC Tauri (pointe sur le serveur distant pour les actions mail/agenda) ; absent du Webmail et d'Android |

---

## 4. Architecture du workspace Rust & des données

### 4.1 Découpage des crates

```text
Cargo.toml (workspace)
├── crates/mail-core/        # lavande-mail (inchangé : IMAP/SMTP/MIME/Store/PGP/CalDAV/Zimbra)
├── crates/mail-api/         # lavande-mail-api (refactor léger : routeur composable `api_routes` sans auth figée)
│   └── bin: lavande-maild   # démon local 127.0.0.1:8790 (mode classique + Tauri local)
└── crates/lavande-server/   # NOUVEAU — binaire `lavande-server` (mode serveur headless + Webmail)
    ├── src/main.rs          # démarrage, config env, workers, graceful shutdown
    ├── src/config.rs        # LAVANDE_SERVER_* + LAVANDE_OIDC_*
    ├── src/auth/            # OIDC Authentik, JWKS cache, web_sessions, device_tokens, pairing
    ├── src/db/              # server.db (SQLite WAL + migrations embarquées)
    ├── src/routes/          # /auth/*, /api/server/*, /api/planning/*, /api/prefs, /api/ai/*, /api/widget/*
    ├── src/workers/         # mail_poller, calendar_poller, ai_pipeline, summary_scheduler, push_dispatcher
    ├── src/events.rs        # bus SSE unifié (event_id monotone + ring buffer pour Last-Event-ID)
    └── src/webmail.rs       # service statique dist/ (ServeDir + SPA fallback + headers sécurité)

server/                      # lavande-sync (E2EE PostgreSQL) — CONSERVÉ INTACT pour le mode classique
src-tauri/                   # coquille PC + Android : mode local ou remote selon connection.json
```

### 4.2 Stockage : deux bases SQLite WAL séparées

Dans `LAVANDE_SERVER_DATA_DIR` (ex. `/var/lib/lavande-server`) :

1. **`mail.db`** (`crates/mail-core/src/store/schema.sql`, v7+) : `accounts`, `folders`, `messages`, `attachments`, `contacts`, `messages_fts`, `mail_decisions`.
2. **`server.db`** (gérée par `lavande-server`) :
   - **Auth & appareils** : `web_sessions`, `devices` (avec `push_endpoint`), `pairing_codes`, `oidc_states`.
   - **Planification & Agenda** : `tasks`, `suggestions`, `calendar_events`, `external_calendar_cache`.
   - **IA & Caches** : `llm_config`, `llm_extractions`, `summaries`, `mail_analyses`, `cleanup_reviews`, `protected_senders`, `ai_usage_daily`.
   - **Préférences & SSE** : `user_prefs`, `server_events` (journal glissant pour `Last-Event-ID`).

---

## 5. Authentification & sécurité (Authentik OIDC + Device Tokens)

- **Verrou mono-utilisateur strict** : `LAVANDE_OWNER_SUB` (et/ou `LAVANDE_OWNER_EMAIL` vérifié). Toute autre identité Authentik reçoit `403 Forbidden`.
- **Webmail** : Authorization Code + PKCE vers Authentik → cookie `lavande_session` (`HttpOnly; Secure; SameSite=Lax`) + garde CSRF (`Origin`/`Sec-Fetch-Site`). Zéro secret dans `localStorage` ni en query string.
- **Clients PC & Android — appairage par code (flux livré, Phase 2b)** :
  - Le Webmail (ou le jeton du démon) appelle `POST /api/server/pairing/create` → `{ code, expires_at, ttl_seconds, qr_payload }`.
  - Code de **6 caractères** sur l'alphabet `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (31 caractères : ni `I`, ni `L`, ni `O`, ni `0`, ni `1` — il se recopie à la main), **TTL 180 s**, **usage unique** (la ligne est supprimée à la consommation), stocké en SHA-256 ; la casse est normalisée à l'échange.
  - `qr_payload` est la chaîne JSON exacte `{"server":"<public_url sans slash final>","code":"ABC234"}`, que le client affiche en QR ; le code seul suffit en saisie manuelle.
  - `POST /auth/pairing/redeem` (sans authentification, c'est le code qui l'est) avec `{ code, name, kind }` — `name` non vide, ≤ 60 caractères ; `kind` ∈ `pc` | `android` → `{ device_id, device_token, name, kind }`. Code inconnu, expiré ou déjà consommé : `400` de nature `config`, avec un message qui ne dit jamais si un code a existé.
  - Émet un `device_token` `lvd_` + 64 hexadécimaux (32 octets aléatoires), stocké en SHA-256 côté serveur et dans le coffre natif côté client. Identifiant d'appareil : 16 hexadécimaux.
  - Le flux **OIDC natif** `/auth/device/{start,poll}` (navigateur système) est **différé à la Phase 5** avec les clients natifs : l'appairage QR/code est le flux livré.
- **SSE sécurisé** : cookie `HttpOnly` sur Webmail ; `fetch()` streaming avec `Authorization: Bearer lvd_...` + `Last-Event-ID` sur PC/Android. Le jeton d'appareil est accepté **en en-tête uniquement** : jamais de `lvd_` en query string (`?token=` reste réservé au jeton du démon sur la boucle locale).
- **Révocation instantanée** : `DELETE /api/server/devices/{id}` (Webmail ou démon) marque `revoked_at` **et** ferme les flux SSE actifs de l'appareil — un client déjà connecté cesse de recevoir le courrier dans la seconde, sans attendre sa prochaine requête. Un appareil révoqué reçoit `401` de nature `auth` (« jeton d'appareil révoqué ou inconnu »).
- **Clé maître du coffre** : support de `LAVANDE_SECRETS_KEY_FILE` (systemd `LoadCredential=secrets_key:/etc/lavande/secrets.key`, `0400 root`).
- **OAuth2 Google / Microsoft** : `LAVANDE_MAIL_PUBLIC_URL=https://lavande.int.lanro.eu` pointe le `redirect_uri` sur `/api/oauth/callback` (enregistrer l'URL dans les Redirect URIs autorisées du client OAuth).

---

## 6. Moteur Headless : Workers de fond & Pipeline IA

**Livré en Phase 3** (côté `lavande-server`) :

1. **`mail_poller`** : IDLE permanent sur `INBOX` (+ gestion ajout/suppression de compte à chaud). La **sync douce périodique** (autres `synced_folders` 15 min + CardDAV 6 h) est livrée dans `events::spawn_periodic_sync`, appelée **par `lavande-server` seul** au démarrage : le mode classique (démon local + coquille Tauri) ne la lance pas, il garde sa synchro déclenchée par l'interface. L'**éviction des corps > 30 jours** est différée (rien ne l'appelle encore).
2. **`calendar_poller`** (`calendar::spawn_poller`) : un passage **au démarrage**, puis toutes les **15 min** (`REFRESH_INTERVAL`). Sources : CalDAV de `calendars.json` (identifiants du coffre `caldav:<id>`, ou du compte mail lié ; toutes les collections découvertes quand la source n'en nomme aucune) et calendriers **Google** des comptes OAuth2 Google, sur la fenêtre `now-30j … now+60j` (une ligne de cache par calendrier, `google:<compte>:<calendar_id>`). → `external_calendar_cache` + SSE `calendar-updated` **si le contenu a changé**. Une source en échec est journalisée (`warn`) et **sa ligne de cache est conservée** telle quelle : le client lit du cache daté, jamais un agenda vide qui ferait croire à une journée libre. **ICS reste un fetch client** (import à la demande), il n'entre pas dans le cache.
3. **`ai_pipeline`** :
   - **Système 1** : triage des nouveaux mails (`ai_folders`) + rattrapage au démarrage → `mail_decisions` → SSE + **wake-up ping UnifiedPush / ntfy** si `should_notify == true` ou TOTP. **Livré** : `push::spawn_dispatcher` écoute le flux interne ; pour chaque événement `mail` dont un `new_mails` a `should_notify == Some(true)` ou un `totp_code`, il `POST` le corps **`wake`** (aucun contenu : ni sujet, ni expéditeur, ni titre) sur `LAVANDE_NTFY_URL/<topic>` de chaque appareil non révoqué qui a un topic, timeout 5 s, **cooldown 2 s par appareil**, échec = `warn` sans rejeu. Le topic est **un aléa par appareil**, réglé par l'appareil lui-même (`PUT /api/server/devices/current/push`) et effacé avec lui à la révocation. `LAVANDE_NTFY_URL` absente ⇒ `https://ntfy.int.lanro.eu` ; vide ⇒ push coupé (répartiteur non lancé, journalisé au démarrage).
   - **Système 2** : si LLM configuré + consentement actif + mail sain (hors phishing/injection) → description rapide (`phrase`), extraction tâches/RDV (`llm_extractions` + `suggestions` dédupliquées `sg:<sha256>`). **Phase 4** ; la moitié serveur de la déduplication est déjà livrée (`POST /api/planning/suggestions`, miroir exact de `src/lib/sync/merge.ts`).
4. **`summary_scheduler`** : pré-calcule le résumé de la période courante (`morning`/`midday`/`evening`/`rolling`) au changement de plage + debounce (2 min) sur nouveaux mails pertinents → `summaries` + SSE `summary-updated`. **Phase 4**.

---

## 7. Contrat API serveur & Flux SSE unifié

- **Découverte** : `GET /api/health` expose `mode: "local" | "server"` et `capabilities: { webmail, oidc, devices, server_planning, server_prefs, server_ai, server_calendar_cache, pgp }`. `devices: true` annonce les jetons d'appareil et l'appairage par code (Phase 2b).
- **Auth & Appareils** : `/auth/{login,callback,logout}`, `/auth/pairing/redeem`, `/api/server/{me,devices,devices/current,devices/{id},pairing/create}` ; `/auth/device/{start,poll}` (OIDC natif) arrive en Phase 5.
- **Planification** (Phase 3, livré) — le serveur stocke le JSON du client **tel quel** et ne valide que `id`, `state` (`todo`/`doing`/`waiting`/`review`/`done`) et le statut des suggestions :
  - `GET /api/planning/tasks` → `{tasks:[Task]}` (`updated_at` décroissant). `PUT /api/planning/tasks/{id}` (corps = Task complet, `id` du corps **égal** au chemin sinon `400 config` ; état inconnu → `400 config`) → `{task}`. `DELETE /api/planning/tasks/{id}` → `204`, inconnu → `404 config`.
  - `GET /api/planning/suggestions` → `{suggestions:[{…MailSuggestion, status, task_id?}]}` (`timestamp` décroissant). `POST /api/planning/suggestions` `{suggestion, restamp?}` → `{created, id}` : identifiant absent ⇒ calculé `sg:` + `base64url(sha256(mailKey|normalizeProposal(proposal)))[0..22]`, `mailKey = account + ":" + mailId` (+ `":" + date + ":" + start` si `kind == "event"`) ; identifiant `sg:` fourni ⇒ repris tel quel. Inconnu → `pending`. Connu + `restamp` + `pending` → `timestamp` remis à l'heure (ligne **et** JSON), sinon aucun effet. **Miroir exact** de `src/lib/sync/merge.ts` (vecteurs de test partagés).
  - `POST /api/planning/suggestions/{id}/accept` `{task}` → `{task}`, statut `accepted` + `task_id` + upsert de la tâche **en une transaction** ; `…/dismiss` → `204` (`dismissed`) ; `…/unpromote` → `204`, supprime la tâche `ts:<bare>` (`bare` = id sans `sg:`) et repasse la suggestion en `pending`, `task_id` NULL. Suggestion inconnue → `404 config`.
  - **Événements** (Phase 5, livré) : `GET /api/planning/events` → `{events:[CalendarEvent]}` (`updated_at` décroissant, le client trie jour+heure) ; `PUT /api/planning/events/{id}` (corps = CalendarEvent, `id` concordant sinon `400 config`, validation `id/date/start/end/title` mais **JSON d'origine stocké** : `caldav`, `attendees`… survivent) → `{event}` ; `DELETE` → `204`, inconnu → `404 config`. Toute mutation réelle publie `planning-updated`. Le webmail lit/écrit tasks+suggestions+events via ces routes (`ServerPlanningProvider`), le mode classique garde le CRDT E2E.
- **Préférences** (Phase 3, livré) : `GET /api/prefs` → `{prefs}` (`{}` si rien n'a été écrit) ; `PUT /api/prefs` `{prefs}` remplace le document entier (JSON à schéma libre, **borne 256 Ko** → `400 config`). Le split « préférences serveur / préférences de l'appareil » est appliqué par le client.
- **Agenda** (Phase 3, livré) : `GET /api/calendar/events` → `{sources:[{id, name, kind, refreshed_at, events:[ExternalEvent]}]}` **depuis le cache seul** (zéro réseau) ; `POST /api/calendar/refresh` relit toutes les sources maintenant → `{refreshed}`, `warn` + cache conservé pour une source en échec. `GET /api/calendar/external` (ICS) reste un fetch client à la demande.
- **Widget** (Phase 3, livré) : `GET /api/widget/summary` → `{mail: WidgetSummary, agenda: WidgetAgendaSummary}` — **lecture seule** du store SQLite et du cache d'agenda, **jamais** d'IMAP ni de réseau (§8 : réveil Android < 2 s). `mail` vient de `widget::summarize` (10 mails, même limite que le pont Android) enrichi de `should_notify` calculé comme le fait la veille IDLE (décision du store, spam neutralisé, filtre de notification) ; `agenda` de `widget_agenda::summarize_agenda` sur les événements du cache convertis en instants Unix, jour courant = minuit–minuit **heure locale de l'hôte** (un `TZID` nommé est lu dans ce même fuseau, le serveur n'embarque pas de base de fuseaux ; `UTC` est respecté).
- **Réveil push** (Phase 3, livré) : `PUT /api/server/devices/current/push` `{topic: string|null}` — **jeton d'appareil seulement** (`403 auth` sinon) — topic de 8 à 128 caractères `[A-Za-z0-9_-]` sinon `400 config`, `null` désinscrit → `204`. `GET /api/server/devices/current` et la liste des appareils exposent `push_topic`.
- **IA centralisée** (Phase 4, livré) : `/api/ai/llm/{config,probe,models}` (clé au coffre `ai:llm`, `llm.json`), `/api/ai/chat` (tous providers, copilot préservé), `/api/ai/{summary,analyse,assist,description,stats}`, `/api/ai/cleanup/{reviews,protected-senders}`. Workers : `ai_pipeline` (extraction tâches/RDV → suggestions `sg:` + descriptions, debounce 2 s, portes `aiTasks.enabled`+`llmConsent`+`llm_ready`, timeout 120 s), `summary_scheduler` (changement de plage + debounce 2 min), purge des caches 30 j. Portage Rust fidèle de `summary`/`analyse`/`description`/`assist`/`triage` (prompts verbatim). Consentement `llmConsent` via `server_prefs`, défaut `false`.
- **SSE unifié** (`GET /api/events`) : `id: <seq>` monotone (premier événement = 1) + `Last-Event-ID` — l'hôte garde les **256 derniers événements** en anneau et rejoue ceux qui suivent l'identifiant présenté, puis reprend le direct sans doublon. Types `mail`, `decision-updated`, `summary-updated`, `planning-updated`, `calendar-updated`, `prefs-updated`, `accounts-updated`. Les trames historiques (`folder-updated`, `account-reauth`) gardent le nom `mail` ; les types serveur portent le leur. Toute mutation de planification publie `planning-updated`, toute écriture de préférences `prefs-updated`, un rafraîchissement d'agenda qui change le cache `calendar-updated` (tous avec `account_id`, `folder_path` vides et `new_mails` vide).

---

## 8. Adaptation Clients (PC, Android & Webmail)

- **`src/lib/connection.ts` + `src/lib/api.ts`** : détection auto `webmail` / `local` / `remote`, base API dynamique, `fetch` SSE avec `Bearer` + `Last-Event-ID`.
- **Adaptateurs** : `PlanningProvider` (REST + SSE), `PrefsProvider` (split préfs serveur vs appareil), `llm.ts` / `summary.ts` / `analyse.ts` / `decision-db.ts` (délégation serveur).
- **Tauri (`src-tauri/src/lib.rs`)** : si `connection.json` est en mode `remote`, le démon mail embarqué n'est **pas** lancé ; commandes Tauri dédiées au coffre du `device_token`.
- **Android (`sync_bridge.rs` + `patch-android.mjs`)** : récepteur **UnifiedPush** recevant le wake-up ping sans contenu → réveil immédiat de `LavandeSyncWorker` → `GET https://lavande.int.lanro.eu/api/widget/summary` (< 2 s, zéro IMAP). Repli WorkManager périodique.
- **Webmail** : même bundle React (`npm run build:webmail`, `VITE_DISTRIBUTION=1`, `VITE_WEBMAIL=1`, sans MCP) servi par `lavande-server` sous `/` + PWA `manifest.webmanifest`.

---

## 9. Déploiement & exploitation (CT 150 · `lavande.int.lanro.eu`)

- **Hôte** : CT 150 existant (`192.168.5.180`, Alma 10, Proxmox GammaWTR).
- **Domaine** : `https://lavande.int.lanro.eu` → `192.168.5.180` (dnsmasq OPNsense + `cf-internal-dns.py` Cloudflare).
- **Nginx** : vhost `/etc/nginx/conf.d/lavande.conf` (443 ssl → `127.0.0.1:8795`) réutilisant `/etc/nginx/tls/{fullchain,privkey}.pem` (`*.int.lanro.eu`), `proxy_buffering off` sur `/api/events`, `client_max_body_size 35m`, headers HSTS/CSP.
- **Systemd** : `lavande-server.service` (utilisateur `lavande`, `LoadCredential=secrets_key:/etc/lavande/secrets.key`).
- **Transition** : cohabitation avec `lavande-sync` (`127.0.0.1:8787`, `synchrolavande.int.lanro.eu`) le temps de valider, puis arrêt/nettoyage de `lavande-sync` + PostgreSQL sur CT 150.
- **Sauvegardes** : timer quotidien `.backup` sur `server.db` + copie chiffrée de `secrets.enc`, `accounts.json`, `calendars.json`, `decision.json`.

---

## 10. Feuille de route (7 phases)

1. **Phase 1 — Socle `lavande-server` & Refactoring `mail-api`** : extraire `api_routes`, créer `crates/lavande-server`, `server.db`, `LAVANDE_SECRETS_KEY_FILE`, gestion IDLE à chaud.
2. **Phase 2 — Authentification Hybride** : OIDC Authentik + `OWNER_SUB` + sessions Webmail + Device Tokens + appairage QR/code + SSE `Last-Event-ID` + révocation immédiate.
3. **Phase 3 — Centralisation Planif, Agenda, Préfs, Nettoyage & Push** : routes REST + workers `calendar_poller`, `mail_poller` étendu, dispatcher UnifiedPush / ntfy.
4. **Phase 4 — Déportation complète de l'IA** : clé LLM serveur, `/api/ai/chat` multi-providers, portage Rust de `summary`/`analyse`/`description-llm`, `ai_pipeline` + `summary_scheduler`.
5. **Phase 5 — Adaptation Clients & Webmail** : `connection.ts`, adaptateurs front, Tauri conditionnel, Android UnifiedPush + `sync_bridge` remote, build Webmail + PWA.
6. **Phase 6 — Déploiement sur CT 150 & Transition** : systemd, nginx `lavande.int.lanro.eu`, DNS, Authentik OIDC, tests prod, puis arrêt `lavande-sync` + PostgreSQL.
7. **Phase 7 — Lecture hors ligne et actions différées (1.5.0)** : les applications PC et mobile retrouvent les dernières listes visitées après une panne réseau, y compris au redémarrage. La recherche hors ligne porte sur le dossier affiché. Les actions de lecture, étoile, déplacement et suppression restent en attente jusqu’à la reconnexion ; vérifiez la file avant de changer de serveur ou de déconnecter l’appareil, ce qui l’efface. Il ne s’agit pas d’une file d’envoi SMTP.

   **Réglages → Synchronisation → Lire les mails hors ligne** conserve sur cet appareil les contenus chargés après activation. Limites : six listes de 200 messages maximum, jusqu’à 60 contenus selon leur taille et l’espace disponible. Pas de pièces jointes, de brouillons ni de corps PGP chiffrés ou déchiffrés. Le stockage de la vue applicative (`localStorage`) n’ajoute pas de chiffrement. Sur un appareil partagé, laissez cette option coupée. La désactivation efface les contenus de cette copie hors ligne, pas les aperçus des listes ni la base du démon. Le webmail ne propose pas cette option et exige une session valide.

---

## 11. Tester la Phase 1 en local

`npm run dev:server` lance le serveur headless `lavande-server` derrière l'interface React **inchangée** : le proxy Vite reçoit `MAIL_API=http://127.0.0.1:8795` et `LAVANDE_MAIL_DATA_DIR` = répertoire de données du serveur, dont il lit le `daemon-token` pour l'injecter.

- `npm run dev:server` : copie les données classiques (`accounts.json`, `mail.db`, `secrets.*`, `calendars.json`, `decision.json` — jamais `daemon-token`) si le démon local est arrêté, build, démarre le serveur sur `127.0.0.1:8795` puis Vite sur 1420.
- `npm run dev:server -- --port 1430` : Vite ailleurs (1420 est souvent pris ; `strictPort` impose un port libre).
- `npm run dev:server -- --fresh` : serveur vierge, aucune copie (ajouter un compte dans l'interface).
- `npm run dev:server -- --no-vite` : l'API seule, au curl (`curl -H "Authorization: Bearer $(cat <dir>/daemon-token)" http://127.0.0.1:8795/api/accounts`).
- `npm run dev:server -- --remote https://lavande.int.lanro.eu --port 1430` : serveur déjà déployé (CT 150), Vite seul en local — ni seed, ni build, ni spawn ; le jeton du CT est lu par défaut dans `~/.local/share/lavande-remote/daemon-token` (`LAVANDE_MAIL_DATA_DIR` explicite prime ; voir `deploy/lavande-server/README.md`).

Variables honorées : `LAVANDE_SERVER_DATA_DIR` (défaut `~/.local/share/lavande-server`), `LAVANDE_SERVER_BIND` (défaut `127.0.0.1:8795`), `LAVANDE_MAIL_DATA_DIR` (données classiques, défaut `~/.local/share/lavande`).

Limite assumée : l'authentification reste le jeton provisoire `daemon-token`, injecté par le proxy ; l'OIDC Authentik et les jetons d'appareil arrivent en Phase 2 (§5).
