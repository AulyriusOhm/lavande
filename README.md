# Lavande — courrier, agenda et planification

Lavande est un client mail pour **Linux, Windows et Android**, également disponible en **webmail auto-hébergé**.
Vous pouvez l’utiliser sur un seul appareil sans serveur Lavande, ou retrouver les mêmes comptes,
calendriers et tâches sur plusieurs appareils en les reliant à votre serveur.

[Téléchargements](https://lavande.lanro.eu/) · [Notes de version](./CHANGELOG.md) · [Auto-hébergement](./docs/SELFHOST.md) · [Dépôt Gitea](https://git.lanro.eu/Roman/lavande) · [Licence GNU AGPL v3](./LICENSE)

## Choisir un mode de connexion

| Mode | Où ouvrir Lavande ? | Qui relève et envoie le courrier ? | Comment se connecter ? |
| --- | --- | --- | --- |
| **Local** | Application PC ou Android | Le moteur intégré à l’appareil, directement auprès du fournisseur IMAP/SMTP | Ajouter une boîte mail sur chaque appareil |
| **Distant** | Même application PC ou Android | Votre instance de `lavande-server`, même quand l’application est fermée | Appairer chaque appareil depuis le webmail |
| **Webmail** | Navigateur, à l’adresse HTTPS de votre serveur | La même instance de `lavande-server` | Ouvrir une session dans le navigateur, sans appairage |

### Local : utiliser l’application seule

Au premier lancement, choisissez **Boîte mail**. Indiquez votre adresse, vérifiez les paramètres de
connexion proposés, puis choisissez les dossiers à synchroniser. Pour une configuration manuelle,
prévoyez les hôtes et ports IMAP et SMTP, le mode de chiffrement (TLS ou STARTTLS) et les identifiants
fournis par votre messagerie.

L’application conserve son cache SQLite dans son répertoire de données. Le service mail tourne dans
le processus de l’application : **aucun démon à installer ou à lancer séparément**. Le mode local
n’est pas un mode hors ligne : la relève et l’envoi nécessitent un accès au fournisseur de messagerie.

### Webmail : se connecter dans le navigateur

Ouvrez l’URL de votre instance, pas le site de téléchargement. Au premier démarrage, créez le compte
propriétaire. Vous pouvez ensuite activer la double authentification TOTP. Si l’instance utilise un
fournisseur d’identité OIDC, suivez plutôt la redirection de connexion. Ajoutez ensuite vos boîtes :
**le compte du webmail et les comptes de messagerie sont distincts**.

Pour héberger votre propre instance mono-utilisateur, suivez le [guide d’installation](./docs/SELFHOST.md).
Il couvre [Docker Compose](./docker-compose.yml), la compilation native, HTTPS, les sauvegardes et les
options Rspamd et ntfy. Le serveur stocke ses données dans SQLite et ne requiert pas PostgreSQL.
Prévoyez un accès privé pour l’initialisation du compte propriétaire et protégez le répertoire de données.

### Distant : appairer un PC ou un téléphone

1. Dans le **webmail**, ouvrez **Réglages → Sécurité → Appareils connectés** (rubrique **Sécurité & PGP**
   sur mobile), puis **Appairer un appareil**. Le code à six caractères est à usage unique et valable trois minutes.
2. Dans l’**application**, choisissez **Serveur Lavande** au premier lancement ou **Réglages → Application → Serveur**
   si elle est déjà configurée. Saisissez l’URL HTTPS du serveur et le code, puis cliquez sur **Connecter**.
3. Si l’assistant de migration apparaît, choisissez les données locales à transférer ou passez cette étape.
   Relancez Lavande si l’application ne redémarre pas automatiquement.

Une fois appairée, l’application utilise un jeton propre à l’appareil et ne démarre plus le service
mail local. Elle partage avec le webmail les comptes, l’agenda, la planification et, si vous utilisez
l’IA, la configuration et les résultats du serveur. Seules les données locales sélectionnées dans l’assistant sont transférées.

Pour revenir au mode local, choisissez **Déconnecter du serveur** dans la même rubrique et confirmez
le redémarrage. Pour retirer l’accès d’un appareil perdu, utilisez **Révoquer** dans le webmail.

## Comptes et données

- **Courrier** : boîte unifiée, fils de discussion, recherche multi-comptes, rédaction enrichie,
  signatures par compte et pièces jointes. Sur PC, `Ctrl+K` ou `⌘K` ouvre la recherche.
- **Agenda et planification** : calendriers CalDAV, Google et ICS, rendez-vous et tâches liés aux messages.
- **Extensions** : [la boutique et le SDK v2](./docs/EXTENSIONS.md) permettent d’installer des paquets signés
  dans **Réglages → Extensions**. Le pilote Umbra / Addy.io est expérimental et désactivé par défaut.
  Avec [Umbra](./docs/EXTENSIONS.md#utiliser-umbra-dans-lavande), gérez vos alias, leurs filtres et la quarantaine,
  retrouvez l’alias dans un message reçu et envoyez une réponse sans utiliser votre adresse réelle.
  Pour ajouter son onglet entre Planification et Réglages, choisissez **Réglages → Umbra → Afficher dans la navigation**.
- **Confidentialité** : les images distantes sont bloquées par défaut. La signature et le chiffrement
  PGP se règlent par compte. En mode distant ou webmail, c’est le serveur qui effectue les opérations
  PGP : il doit avoir accès aux clés privées utilisées.
- **Secrets** : les mots de passe et jetons OAuth des boîtes sont confiés au trousseau système ou à un
  coffre chiffré selon la plateforme et la configuration. Ce coffre ne chiffre pas l’intégralité du
  cache SQLite. Voir [Stockage des secrets](./docs/mail-core.md#stockage-des-secrets).
- **IA** : pour les résumés, les suggestions et l’aide à la rédaction, choisissez le modèle et son
  fournisseur dans les réglages. Un modèle distant peut recevoir du contenu de vos messages, même si
  l’application fonctionne en mode local.

### Connexion Google et Microsoft

**Microsoft** utilise un code à valider dans le navigateur, sans URL de retour à enregistrer.
[`.env.production`](./.env.production) fournit l’identifiant public `VITE_OAUTH_CLIENT_ID` pour les
compilations qui chargent ce fichier.

Pour **Google OAuth**, le type de client dépend de l’adresse de retour :

- **Application locale** : client « Application de bureau » avec retour sur la boucle locale. Pour une
  compilation personnalisée, `VITE_GOOGLE_CLIENT_ID` et `VITE_GOOGLE_CLIENT_SECRET` peuvent être
  définis dans `.env.production.local` (ignoré par Git).
- **Serveur et webmail** : client « Application Web » avec l’URI exacte
  `https://mail.exemple.fr/api/oauth/callback` en remplaçant le domaine par le vôtre. Renseignez-le dans
  les options avancées de **Réglages → Comptes** du webmail ou via `LAVANDE_MAIL_GOOGLE_CLIENT_ID` et
  `LAVANDE_MAIL_GOOGLE_CLIENT_SECRET` côté serveur.

Les variables `VITE_*` sont intégrées au code client : **n’y placez jamais le secret d’un client Web**.
Détails : [OAuth2 et API mail](./docs/mail-core.md#oauth2-apioauth).

## Développer depuis les sources

Depuis la racine du dépôt, utilisez une version à jour de Node.js 22 avec npm, Rust stable avec Cargo
et un compilateur C. Installez les dépendances JavaScript avec `npm ci`. Les exemples utilisent Bash.

### Application native

Après installation des [prérequis Tauri v2](https://v2.tauri.app/start/prerequisites/) de votre plateforme :

```bash
npm run tauri -- dev                   # démarre Vite et l’application de bureau
npm run tauri -- build --bundles rpm   # exemple de paquet Linux, avec rpmbuild
```

En mode local, Tauri démarre lui-même l’API sur `127.0.0.1:8790`. Ne lancez pas en parallèle le démon
indépendant décrit ci-dessous sur le même port.

Pour Android, installez le JDK 21, le SDK, le NDK et les cibles Rust indiquées dans le
[guide Android](./docs/android.md). Adaptez `JAVA_HOME`, `ANDROID_HOME` et `NDK_HOME` au besoin.

```bash
source scripts/android-env.sh
npm run android:init           # initialise Gradle et applique scripts/patch-android.mjs
npm run android:build:debug     # APK de débogage
```

Pour un APK arm64 signé, définissez `LAVANDE_KEYSTORE_PASSWORD` dans l’environnement, puis lancez
`npm run android:build` et `adb install -r artifacts/apk/Lavande.apk`. Le [script de signature](./scripts/build-android-release.sh)
crée `~/.android/lavande-release.jks` si nécessaire. Conservez la clé et son mot de passe hors du dépôt :
Android exige la même clé pour mettre à jour une installation existante.

### Interface dans le navigateur avec le service local

C’est une alternative à Tauri pour développer l’interface, **pas le webmail**. Dans un premier terminal,
lancez le démon et attendez qu’il écoute sur `127.0.0.1:8790` :

```bash
cargo run -p lavande-mail-api --bin lavande-maild
```

Dans un second terminal :

```bash
npx vite --host 127.0.0.1
```

Ouvrez `http://127.0.0.1:1420/?desktop` pour le bureau ou `http://127.0.0.1:1420/?app` pour le mobile.
Ces paramètres changent la présentation, pas les données. Par défaut, l’interface appelle l’API réelle.

- Le [proxy Vite](./vite.config.ts) lit `daemon-token` au démarrage et l’ajoute aux requêtes `/api`.
  Relancez Vite si le jeton a été créé entre-temps. Pour isoler les données, exportez le même
  `LAVANDE_MAIL_DATA_DIR` dans les deux terminaux (par défaut, `$XDG_DATA_HOME/lavande` ou `~/.local/share/lavande`).
- [scripts/mail-service.sh](./scripts/mail-service.sh) propose aussi `start`, `status`, `restart` et
  `stop`. Il attend le binaire dans `~/.cache/lavande-build/target/debug/` et utilise par défaut
  `~/.local/share/lavande` pour les données.
- `npm run dev` sert l’interface à la racine et `npm run dev:portal` sous `/lavande/`.
  [scripts/dev-web.sh](./scripts/dev-web.sh) lance la variante `/lavande/` dans Docker. Ces trois
  commandes écoutent sur **toutes les interfaces**. Restreignez l’accès au port 1420 : le proxy
  donne accès à l’API authentifiée. Ne l’exposez pas comme webmail.
- Pour explorer l’interface sans boîte ni démon : `VITE_MAIL_BACKEND=demo VITE_DEMO_READONLY=1 npx vite --host 127.0.0.1`.
  Cette [démo en lecture seule](./src/lib/demo-mode.ts) utilise des données fictives. Les compilations
  de distribution imposent le mode API (`VITE_DISTRIBUTION=1`).

### Serveur et webmail

Pour tester le parcours de connexion du navigateur, compilez le webmail et faites servir `dist/` par
`lavande-server`. Exemple avec un proxy HTTPS local configuré pour `mail.exemple.fr` :

```bash
npm run build:webmail
LAVANDE_SERVER_WEBMAIL_DIR="$PWD/dist" \
LAVANDE_SERVER_DATA_DIR="$HOME/.local/share/lavande-server-dev" \
LAVANDE_MAIL_PUBLIC_URL=https://mail.exemple.fr \
LAVANDE_MAIL_SECRETS=file \
  cargo run -p lavande-server
```

Le serveur écoute par défaut sur `127.0.0.1:8795`. Dans la réponse de `curl -fsS http://127.0.0.1:8795/api/health`,
vérifiez que `mode` vaut `server` et `capabilities.webmail` vaut `true`. Le proxy doit transmettre `/`, `/auth/` et
`/api/` à la même instance, sans mise en tampon du flux `/api/events` (SSE). Voir l’[exemple Nginx](./docker/nginx.conf.example).

Pour travailler sur l’API seule, `npm run dev:server -- --fresh --no-vite` lance le serveur sans copier
les données du démon local. `--fresh` ne vide pas un répertoire serveur existant. Sans cette option,
[le script](./scripts/dev-server.mjs) peut copier les comptes, la base et le coffre locaux au premier démarrage.

## Vérifier les changements

```bash
npm run build                  # TypeScript et compilation Vite standard
npm run typecheck:tests
npm test                       # Vitest
npm run mail:fmt
npm run mail:clippy
npm run mail:test              # cargo test --workspace
```

Les tests d’intégration de l’extension Rspamd lancent des services factices sur `127.0.0.1:11333`
et `127.0.0.1:11334`. Exécutez-les dans un environnement où ces deux ports sont libres.
La [recette Umbra](./docs/EXTENSIONS.md#recette-umbra-sans-compte-de-production) utilise une image Docker locale et des alias jetables.

Le [workspace Cargo](./Cargo.toml) couvre `mail-core`, `mail-api` et `lavande-server`, pas `src-tauri/`
ni l’ancien serveur `server/`. Pour tester l’appairage et la révocation sur une instance jetable :

```bash
cargo build -p lavande-server
node scripts/e2e-server.mjs
```

### Tests IMAP et SMTP avec GreenMail

Les tests réseau utilisent GreenMail dans Docker et un certificat généré avec OpenSSL. Les scénarios
`live` sont ignorés par défaut et s’exécutent en série sur la même boîte :

```bash
scripts/mail-test-server.sh start
npm run mail:test:live
scripts/mail-test-server.sh stop
```

Pour un essai manuel, démarrez GreenMail, puis lancez le démon avec
`LAVANDE_MAIL_EXTRA_ROOTS="$HOME/.cache/lavande/mail-test/cert.pem"` dans son environnement.
Utilisez `roman@lavande.test` / `secret` avec TLS implicite, IMAP `localhost:3993` et SMTP `localhost:3465`.

La [suite web de bout en bout](./docs/E2E.md) pilote les vues PC et mobile avec Playwright. Elle
**recrée le conteneur GreenMail** et utilise un démon jetable sur le port 8791 et Vite sur le port 1422.
Prévoyez Chromium (`CHROMIUM_BIN` pour indiquer son chemin) et compilez d’abord le démon au même emplacement
que celui utilisé par le script :

```bash
export CARGO_TARGET_DIR="$PWD/target"
cargo build -p lavande-mail-api
npm run e2e:ui
scripts/mail-test-server.sh stop
```

## Repères dans le dépôt

| Chemin | Rôle |
| --- | --- |
| [crates/mail-core](./crates/mail-core/) | Moteur Rust `lavande-mail` : IMAP, SMTP, MIME, OAuth2, PGP, SQLite et calendriers. [Contrats et schéma](./docs/mail-core.md) |
| [crates/mail-api](./crates/mail-api/) | API HTTP et événements SSE, intégrés à Tauri et au serveur ou exécutés via `lavande-maild` |
| [crates/lavande-server](./crates/lavande-server/) | Serveur et webmail. Le [plan d’architecture](./docs/CLIENT_SERVER.md) décrit aussi des pistes de développement ; voir les [notes de version](./CHANGELOG.md) pour les fonctions publiées. |
| [src-tauri](./src-tauri/) | Application native Tauri v2 et [choix du service au démarrage](./src-tauri/src/lib.rs) |
| [src](./src/) | Interface React 19, TypeScript, Vite et Tailwind CSS v4. [Connexion](./src/lib/connection.ts), [client HTTP](./src/lib/api.ts), [adaptation des messages](./src/lib/mail-backend.ts) et [choix de la vue](./src/lib/native.ts) |
| [server](./server/) | `lavande-sync`, serveur historique de [synchronisation chiffrée de bout en bout](./docs/SYNC.md) sur PostgreSQL. Il ne sert pas le webmail et n’est pas requis par `lavande-server`. |

- **Compilation** : [scripts npm](./package.json) et [configuration Tauri](./src-tauri/tauri.conf.json).
  `npm run build:distribution` est exécuté avant la compilation native. `npm run build:webmail` active
  aussi `VITE_WEBMAIL=1`. Les deux écrivent dans `dist/` : reconstruisez la cible voulue après un changement.
  Les compilations Android (`VITE_PLATFORM=android`) et webmail excluent les modules MCP.
- **Interface** : [principes de design](./DESIGN.md), [captures](./design/), [styles](./src/index.css),
  [thèmes Lavande et Orchidée](./src/lib/theme.tsx), [composants](./src/components/ui/) inspirés de
  [Magic UI](https://magicui.design/docs/components) et [site vitrine](./site-vitrine/README.md).
- **Maintenance** : [intégration continue](./docs/CI.md), [signatures](./docs/SIGNING.md),
  [mises à jour](./docs/UPDATER.md) et [règles des notes de version](./docs/PATCHNOTES.md).
