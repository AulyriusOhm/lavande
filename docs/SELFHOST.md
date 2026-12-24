# Auto-héberger un serveur Lavande

Lavande fonctionne en **mode autonome** (l'application PC ou Android parle directement à vos boîtes IMAP/SMTP), mais peut aussi tourner en **mode Client–Serveur** sur une machine à vous (NAS, mini-PC, Raspberry Pi, VPS).

En mode serveur, une seule instance `lavande-server` veille 24h/24 sur vos boîtes, calcule vos résumés et suggestions IA une seule fois, peut filtrer le spam avec l’extension Anti-spam & phishing, met en cache vos calendriers et sert un **Webmail complet** auquel vos apps PC et Android s'appairent en un scan de QR code.

---

## Prérequis

- Une machine Linux avec **Docker** et **Docker Compose** (`docker compose version`).
- Un **nom de domaine** pointant vers votre serveur (ex. `mail.exemple.fr`) pour obtenir automatiquement un certificat HTTPS Let's Encrypt avec Caddy — ou un accès LAN/VPN (WireGuard, Tailscale) avec votre propre reverse proxy.
- **Aucune base externe requise** : tout vit dans un seul volume `/data` (SQLite WAL + coffre chiffré XChaCha20-Poly1305 dont la clé `secrets.key` est générée automatiquement au premier démarrage).

---

## 1. Démarrage rapide (5 minutes)

```bash
git clone https://git.lanro.eu/Roman/lavande.git
cd lavande

cp docker/.env.example .env
```

Éditez `.env` et renseignez au minimum votre domaine :

```env
LAVANDE_DOMAIN=mail.exemple.fr
LAVANDE_MAIL_PUBLIC_URL=https://mail.exemple.fr
```

Lancez Lavande avec Caddy (certificat HTTPS automatique sur les ports 80/443) :

```bash
docker compose --profile caddy up -d
```

> **Sans Caddy (reverse proxy existant ou test local)** : lancez simplement `docker compose up -d`. Le serveur écoute alors sur `127.0.0.1:8795` (modifiable via `LAVANDE_HOST_BIND` dans `.env`).

Vérifiez que tout tourne :

```bash
docker compose ps
curl -fsS http://127.0.0.1:8795/api/health
```

---

## 2. Premier lancement : mot de passe maître & TOTP 2FA

1. Ouvrez `https://mail.exemple.fr` dans votre navigateur.
2. L'assistant de premier démarrage s'affiche automatiquement :
   - Saisissez votre adresse e-mail et un **mot de passe maître** (10 caractères minimum, haché en Argon2id).
   - Juste après la création, Lavande vous propose d'activer la **double authentification (TOTP)** : scannez le QR code avec Aegis, Ente Auth, Bitwarden, 1Password ou Google Authenticator, puis saisissez le code à 6 chiffres.
3. Ajoutez ensuite votre première boîte mail (IMAP/SMTP, Zimbra, ou OAuth2 Google/Microsoft).

> Vous pouvez modifier votre mot de passe maître ou activer/désactiver la 2FA TOTP à tout moment dans **Réglages → Sécurité → Appareils connectés**.

---

## 3. Appairer vos applications PC et Android

Une fois connecté au Webmail :

1. Ouvrez **Réglages → Sécurité → Appareils connectés** et cliquez sur **Ajouter un appareil**.
2. Un **QR code** et un **code à 6 caractères** (valable 3 minutes, usage unique) s'affichent.
3. Sur votre **application PC ou Android**, ouvrez **Réglages → Connexion serveur → Se connecter à un serveur Lavande** :
   - Sur Android, scannez directement le QR code.
   - Sur PC, renseignez `https://mail.exemple.fr` et saisissez le code à 6 caractères.
4. L'appareil reçoit un jeton `lvd_…` stocké dans le trousseau système (ou Android Keystore) et bascule instantanément en mode serveur (0 connexion IMAP directe sur le téléphone, batterie préservée).

Vous pouvez révoquer n'importe quel appareil en un clic depuis le Webmail : ses flux SSE temps réel sont coupés immédiatement.

---

## 4. Options recommandées (profils Docker Compose)

Les profils sont cumulables librement :

```bash
docker compose --profile caddy --profile rspamd --profile ntfy up -d
```

### Anti-spam serveur (Rspamd + Valkey)

Le profil `--profile rspamd` démarre **Rspamd** et **Valkey**, mais n’active aucune analyse. Le conteneur Rspamd partage le réseau de `lavande` pour que l’adaptateur officiel puisse contacter la boucle locale (`127.0.0.1:11333`, contrôleur `:11334`). Ne publiez pas ces ports. Hors Docker, installez Rspamd sur la même machine que le serveur.

Dans le webmail, ouvrez **Réglages → Extensions → Découvrir**, installez **Anti-spam & phishing**, puis activez-le dans **Installées**. Dans la nouvelle rubrique **Réglages → Anti-spam & phishing**, cliquez sur **Tester Rspamd**. Seuil initial : 6. Le classement automatique et l’apprentissage restent facultatifs. Les anciens réglages Rspamd n’activent pas l’extension. La désinstallation de l’extension ne désinstalle pas les services Docker.

### Notifications push instantanées Android (ntfy / UnifiedPush)

Sans `ntfy`, l'application Android relève le serveur périodiquement via WorkManager.
Pour des alertes instantanées (< 2 s, idéal pour les codes TOTP et mails urgents) :

1. Lancez le profil `--profile ntfy` (ou utilisez votre propre serveur ntfy).
2. Exposez ntfy en HTTPS (ex. `https://ntfy.exemple.fr`) et renseignez dans `.env` :
   ```env
   LAVANDE_NTFY_URL=https://ntfy.exemple.fr
   ```
3. Redémarrez `docker compose up -d`. Lavande n'envoie qu'un ping `wake` **sans aucun contenu** (ni sujet, ni expéditeur) ; l'application Android se réveille et va lire le résumé directement sur votre serveur Lavande.

---

## 5. Reverse proxy alternatif (Nginx ou Traefik)

Si vous avez déjà un reverse proxy sur votre machine :

- **Traefik** : des labels prêts à l'emploi (incluant `flushinterval=-1` pour SSE) sont commentés dans [`docker-compose.yml`](../docker-compose.yml).
- **Nginx** : reprenez le modèle générique [`docker/nginx.conf.example`](../docker/nginx.conf.example) en veillant particulièrement à :
  - `proxy_buffering off;` et `proxy_read_timeout 3600s;` sur `/api/events` (flux SSE),
  - `client_max_body_size 2g;` sur `/api/backup/` (sauvegardes chiffrées),
  - `client_max_body_size 35m;` sur `/` (pièces jointes).

---

## 6. Option avancée : SSO OIDC (Authentik, Authelia, Pocket ID, Keycloak…)

Si vous utilisez déjà un fournisseur d'identité OIDC, renseignez ces 5 variables dans `.env` :

```env
LAVANDE_OIDC_ISSUER=https://auth.exemple.fr/application/o/lavande/
LAVANDE_OIDC_CLIENT_ID=...
LAVANDE_OIDC_CLIENT_SECRET=...
LAVANDE_OWNER_EMAIL=vous@exemple.fr
# ou LAVANDE_OWNER_SUB=...
```

Déclarez `https://mail.exemple.fr/auth/callback` comme **Redirect URI** autorisée chez votre fournisseur OIDC.
Lorsque OIDC est actif, l'assistant de premier démarrage local est désactivé par sécurité et seul votre compte propriétaire (`LAVANDE_OWNER_EMAIL` ou `LAVANDE_OWNER_SUB`) peut ouvrir le Webmail.

---

## 7. Comptes Gmail et Microsoft (OAuth2) en mode serveur

En mode serveur, le retour OAuth2 pointe sur `https://mail.exemple.fr/api/oauth/callback`.
Pour connecter un compte Gmail ou Outlook/Microsoft 365 depuis votre serveur privé :

1. Créez un client OAuth2 dans la console Google Cloud (ou Entra ID / Azure pour Microsoft) en ajoutant `https://mail.exemple.fr/api/oauth/callback` dans les **Redirect URIs**.
2. Ajoutez vos identifiants dans `.env` (`LAVANDE_MAIL_GOOGLE_CLIENT_ID` / `LAVANDE_MAIL_GOOGLE_CLIENT_SECRET` ou `LAVANDE_MAIL_MICROSOFT_CLIENT_ID`).

---

## 8. Sauvegardes et mises à jour

### Sauvegardes
Toutes les données vivent dans le volume Docker `lavande_data` (`/data`) :
- `server.db` (comptes locaux, appareils, planification, préférences, caches)
- `mail.db` (index et cache des messages)
- `secrets.enc` et `secrets.key` (coffre chiffré des mots de passe IMAP/OAuth/PGP)

Vous pouvez également déclencher ou planifier des **sauvegardes chiffrées téléchargeables** directement depuis **Réglages → Sauvegarde & migration** dans le Webmail.

### Mises à jour

```bash
git pull
docker compose --profile caddy up -d --build
```

Les migrations SQLite de `mail.db` et `server.db` s'appliquent automatiquement au démarrage.

---

## 9. Compilation native (sans Docker)

Si vous préférez compiler et exécuter `lavande-server` directement sur une machine Linux (avec Rust stable, Node.js 22 et un compilateur C `build-essential`) :

```bash
git clone https://git.lanro.eu/Roman/lavande.git
cd lavande

# 1. Compiler le Webmail (sortie dans dist/)
npm ci
npm run build:webmail

# 2. Compiler le binaire lavande-server (sortie dans target/release/lavande-server)
cargo build --release --locked -p lavande-server

# 3. Démarrer le serveur (exemple local)
mkdir -p /var/lib/lavande-server
LAVANDE_SERVER_BIND=127.0.0.1:8795 \
LAVANDE_SERVER_DATA_DIR=/var/lib/lavande-server \
LAVANDE_SERVER_WEBMAIL_DIR="$PWD/dist" \
LAVANDE_MAIL_PUBLIC_URL=https://mail.exemple.fr \
LAVANDE_MAIL_SECRETS=file \
  ./target/release/lavande-server
```

Placez ensuite un reverse proxy HTTPS (Caddy, Nginx via [`docker/nginx.conf.example`](../docker/nginx.conf.example) ou Traefik) devant `127.0.0.1:8795`.

---

## 10. `lavande-server` vs `lavande-sync` (`server/`)

Le dépôt contient deux serveurs Rust distincts :

- **`crates/lavande-server` (`lavande-server`, recommandé)** : le serveur tout-en-un documenté sur cette page — relève IMAP/SMTP 24h/24, Webmail, agenda, planification, IA, extension Rspamd facultative, appairage PC/Android, une seule base SQLite sans dépendance externe.
- **`server/` (`lavande-sync`, historique / optionnel)** : ancien serveur dédié uniquement à la synchronisation chiffrée de bout en bout (E2EE) de la planification sur PostgreSQL ([`docs/SYNC.md`](./SYNC.md)). Il n'est **pas nécessaire** pour auto-héberger Lavande : utilisez `lavande-server`.
