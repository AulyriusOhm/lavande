# Auto-héberger un serveur Lavande

Lavande fonctionne en **mode autonome** (l'application PC ou Android parle directement à vos boîtes IMAP/SMTP), mais peut aussi tourner en **mode Client–Serveur** sur une machine à vous (NAS, mini-PC, Raspberry Pi, VPS).

Une instance `lavande-server` sert le webmail et l’API de vos appareils pour **un propriétaire** et plusieurs boîtes. Elle accède aux messages, mots de passe et clés privées. Choisissez un hôte de confiance, à jour, avec stockage local persistant. Ce n’est ni un serveur SMTP entrant, ni le projet historique `server/`.

---

## Prérequis

- Linux, Git, Python 3.9+ (bibliothèque standard), curl, **Docker Engine local à jour** (28+ pour l’isolation des ports loopback), plugins **Compose ≥ 2.24** et Buildx. Les droits Docker donnent des privilèges élevés. N’utilisez pas de contexte distant.
- La machine compile depuis les sources : accès sortant aux registres Docker, npm, crates.io et miroirs Debian, plusieurs Go libres et de la mémoire pour Rust. La première compilation peut être longue. Pas besoin de Node, Rust ou PostgreSQL sur l’hôte Docker.
- Pour l’essai privé : port TCP 8795 libre sur `127.0.0.1`, aucun domaine nécessaire. Pour publier avec Caddy : DNS A/AAAA pointant vers cet hôte, TCP 80/443 libres et joignables (UDP 443 facultatif pour HTTP/3). Sinon, utilisez un proxy HTTPS existant, éventuellement sur VPN.

```bash
python3 --version
docker version
docker compose version
docker buildx version
df -h .
```

---

## 1. Démarrage privé

```bash
git clone https://git.lanro.eu/Roman/lavande.git
cd lavande

python3 scripts/selfhost.py init    # crée .env en 0600, jamais d’écrasement
python3 scripts/selfhost.py check   # contrôle la configuration résolue, sans démarrer
python3 scripts/selfhost.py up      # construit et attend uniquement lavande
```

`Initialisation requise` est normal au premier démarrage. **Le premier visiteur peut créer le propriétaire.** N’activez pas encore de proxy, redirection de port ou tunnel public. Sur une machine partagée, limitez aussi l’accès des autres utilisateurs locaux. `up` ne coupe pas un proxy déjà actif. Pour un SSO exclusif, configurez le §6 et l’URL HTTPS du §2 **avant** `up`, sans créer de compte local.

L’assistant utilise le fichier Compose fourni, sans surcharge, depuis la racine du dépôt. Gardez le même dossier et nom de projet Compose pour retrouver votre volume. Les variables exportées dans le shell priment sur `.env` : vérifiez l’URL annoncée par `check`. Ne faites pas `source .env` et ne partagez ni `.env`, ni `docker compose config` sans `-q` (secrets).

---

## 2. Premier lancement : mot de passe maître & TOTP 2FA

1. Ouvrez `http://localhost:8795` sur l’hôte. Pour un VPS, lancez `ssh -N -L 127.0.0.1:8795:127.0.0.1:8795 utilisateur@serveur` sur votre PC et ouvrez cette même URL sur le PC.
2. L'assistant de premier démarrage s'affiche automatiquement :
   - Saisissez votre adresse e-mail et un **mot de passe maître** (10 caractères minimum, haché en Argon2id).
   - Juste après la création, Lavande vous propose d'activer la **double authentification (TOTP)** : scannez le QR code avec Aegis, Ente Auth, Bitwarden, 1Password ou Google Authenticator, puis saisissez le code à 6 chiffres.
3. Exécutez `python3 scripts/selfhost.py doctor` : il doit confirmer l’API, le webmail et la configuration de connexion. Il échoue si le propriétaire reste à créer. Pour un essai local, arrêtez-vous ici ; `docker compose stop lavande` conserve les données.

### Publier en HTTPS

Dans `.env`, remplacez ces deux valeurs ensemble, sans chemin ni barre finale :

```env
LAVANDE_DOMAIN=mail.exemple.fr
LAVANDE_MAIL_PUBLIC_URL=https://mail.exemple.fr
```

```bash
python3 scripts/selfhost.py up      # applique l’URL HTTPS, réutilise le volume
python3 scripts/selfhost.py caddy   # seulement pour le proxy fourni, après contrôle du propriétaire ou d’OIDC
curl -fsS https://mail.exemple.fr/api/health
```

Avec un proxy existant, sautez `caddy` et appliquez le §5. Gardez `LAVANDE_HOST_BIND=127.0.0.1:8795` : jamais de HTTP brut sur le LAN. Les modèles Caddy et Nginx bloquent `/auth/setup` en façade. Reconnectez-vous via HTTPS (cookies `Secure`), vérifiez la connexion puis ajoutez vos boîtes. Ne contournez pas les erreurs de certificat.

> Vous pouvez modifier votre mot de passe maître ou activer/désactiver la 2FA TOTP à tout moment dans **Réglages → Sécurité → Appareils connectés**.

---

## 3. Appairer vos applications PC et Android

Une fois connecté au Webmail :

1. Ouvrez **Réglages → Sécurité → Appareils connectés → Appairer un appareil**.
2. Dans l’application PC ou Android, choisissez **Serveur Lavande** au premier lancement ou **Réglages → Application → Serveur**.
3. Renseignez l’URL HTTPS et le code à six caractères du webmail (usage unique, trois minutes). Suivez l’assistant de migration s’il apparaît.

Vous pouvez révoquer n'importe quel appareil en un clic depuis le Webmail : ses flux SSE temps réel sont coupés immédiatement.

---

## 4. Options recommandées (profils Docker Compose)

Après l’initialisation, les profils sont cumulables (omettez `--profile caddy` si vous avez votre propre proxy) :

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
3. Réappliquez la commande Compose avec vos profils. Lavande n'envoie qu'un ping `wake` **sans aucun contenu** (ni sujet, ni expéditeur) ; l'application Android se réveille et va lire le résumé directement sur votre serveur Lavande.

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

- Google : créez un client **Application Web** avec l’URI exacte `https://mail.exemple.fr/api/oauth/callback`. Renseignez `LAVANDE_MAIL_GOOGLE_CLIENT_ID` et `LAVANDE_MAIL_GOOGLE_CLIENT_SECRET` dans `.env`, jamais dans des variables `VITE_*`.
- Microsoft : validation par code d’appareil, sans URI de retour. Pour votre propre client public Entra, activez les flux de clients publics et indiquez `LAVANDE_MAIL_MICROSOFT_CLIENT_ID`.
- Relancez `python3 scripts/selfhost.py up` après modification.

---

## 8. Sauvegardes et mises à jour

### Sauvegardes
Toutes les données vivent dans le volume Docker `lavande_data` (`/data`) :
- `server.db` (comptes locaux, appareils, planification, préférences, caches)
- `mail.db` (index et cache des messages)
- `secrets.enc` et `secrets.key` (coffre chiffré des mots de passe IMAP/OAuth/PGP)

Le coffre et sa clé résident ensemble. Protégez **tout** le volume, y compris les bases SQLite non chiffrées et `daemon-token`. Avant une mise à jour, arrêtez la pile (`docker compose --profile '*' stop`), prenez un instantané cohérent du volume et conservez une copie chiffrée hors hôte avec `.env` protégé séparément. Testez la restauration hors ligne. **`docker compose down -v` détruit les volumes.**

Vous pouvez également déclencher ou planifier des **sauvegardes chiffrées téléchargeables** directement depuis **Réglages → Sauvegarde & migration** dans le Webmail.

### Mises à jour

```bash
git pull --ff-only
python3 scripts/selfhost.py up
python3 scripts/selfhost.py doctor
python3 scripts/selfhost.py caddy  # si utilisé ; réactivez aussi vos profils du §4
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
install -d -m 700 "$HOME/.local/share/lavande-server"
LAVANDE_SERVER_BIND=127.0.0.1:8795 \
LAVANDE_SERVER_DATA_DIR="$HOME/.local/share/lavande-server" \
LAVANDE_SERVER_WEBMAIL_DIR="$PWD/dist" \
LAVANDE_MAIL_PUBLIC_URL=http://localhost:8795 \
LAVANDE_MAIL_SECRETS=file \
  ./target/release/lavande-server
```

Utilisez un compte système dédié non privilégié. Créez le propriétaire en privé (§2), contrôlez `curl -fsS http://127.0.0.1:8795/auth/status` (`setup_required: false`, `local_enabled: true`), puis relancez avec `LAVANDE_MAIL_PUBLIC_URL=https://mail.exemple.fr` avant de placer le proxy HTTPS devant `127.0.0.1:8795`. En natif, exportez les variables dans le service : le binaire ne lit pas le `.env` Compose.

---

## 10. Diagnostic et essai jetable

| Symptôme | Vérification |
| --- | --- |
| Compose refuse le fichier | `docker compose version`, `docker compose config -q`, puis `python3 scripts/selfhost.py check`. Utilisez le plugin, pas `docker-compose` v1. |
| Compilation interrompue | Contrôlez Buildx, les accès réseau, `docker system df` et la mémoire. En cas de manque de RAM, réduisez le parallélisme de `cargo build` dans le Dockerfile (`-j 1`). |
| Port occupé | `ss -ltn` ; adaptez le port de `LAVANDE_HOST_BIND` **et**, en local, celui de `LAVANDE_MAIL_PUBLIC_URL`, du navigateur et du tunnel. |
| Service arrêté, 502 ou page vide | `docker compose ps -a`, `docker compose logs --tail=50 lavande`, `python3 scripts/selfhost.py doctor`. Vérifiez que `/api/health` annonce `mode: server` et `capabilities.webmail: true`. Pour un montage personnalisé, `/data` doit être inscriptible par l’UID 1000. |
| Assistant inattendu après mise à jour | Coupez le proxy. Vérifiez le projet Compose, le volume et les paramètres OIDC avant toute création de compte. |
| Boucle de connexion ou certificat absent | Comparez `public_url` à l’adresse HTTPS réelle, contrôlez DNS IPv4 **et** IPv6, ports et `docker compose --profile caddy logs --tail=50 caddy`. Testez depuis un autre réseau. Ne publiez pas de journaux non expurgés. |

Depuis le dépôt, sans toucher à votre `.env`, aux volumes ou à une instance existante :

```bash
python3 -B scripts/test-selfhost.py  # Compose config uniquement, aucun conteneur
# Facultatif : avec les prérequis natifs, dont npm ci déjà effectué
npm run build:webmail -- --outDir target/selfhost/webmail
cargo build --locked -p lavande-server
python3 -B scripts/test-selfhost.py --native --webmail target/selfhost/webmail
```

L’essai natif lance un processus sur un port local libre, crée un propriétaire fictif, vérifie le cookie HTTPS et la persistance après redémarrage, puis supprime les données temporaires. Il ne valide ni DNS/TLS, ni fournisseur OIDC, ni messagerie réelle.

## 11. `lavande-server` vs `lavande-sync` (`server/`)

Le dépôt contient deux serveurs Rust distincts :

- **`crates/lavande-server` (`lavande-server`, recommandé)** : le serveur tout-en-un documenté sur cette page — relève IMAP/SMTP 24h/24, Webmail, agenda, planification, IA, extension Rspamd facultative, appairage PC/Android, une seule base SQLite sans dépendance externe.
- **`server/` (`lavande-sync`, historique / optionnel)** : ancien serveur dédié uniquement à la synchronisation chiffrée de bout en bout (E2EE) de la planification sur PostgreSQL ([`docs/SYNC.md`](./SYNC.md)). Il n'est **pas nécessaire** pour auto-héberger Lavande : utilisez `lavande-server`.
