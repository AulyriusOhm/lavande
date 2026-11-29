# lavande-server — installation sur le CT 150 (Alma 10)

## Build (jamais sur l'hôte : glibc 2.43 ≠ 2.39)

L'image `lavande-rpm-builder:latest` est une Debian 12 : son glibc 2.36 reste
compatible avec Alma 10 (2.39), alors qu'un binaire compilé avec le toolchain
hôte réclame une glibc plus récente et refuse de démarrer sur le CT.

```bash
docker run --rm -v "$PWD":/src -v "$HOME/.cargo/registry":/root/.cargo/registry \
  -e CARGO_TARGET_DIR=/work/target -w /src lavande-rpm-builder:latest \
  bash -lc 'cargo build --release -p lavande-server && cp /work/target/release/lavande-server /src/artifacts/lavande-server-alma && chown 1000:1000 /src/artifacts/lavande-server-alma'
```

## Transfert et installation

Nihyl (`sftp_upload` vers le CT) ou `pct push 150 artifacts/lavande-server-alma /usr/local/bin/lavande-server` via gammaWTR.

- `/usr/local/bin/lavande-server` — 0755 root.
- `/etc/lavande/secrets.key` — 0400 root (clé maître, lue seulement via `LoadCredential`).
- `/var/lib/lavande-server` — 0750 `lavande:lavande` ; `accounts.json`, `secrets.enc`, `mail.db`, `daemon-token` en 0600 `lavande`.
- `/etc/systemd/system/lavande-server.service` + `lavande-server.service.d/zzzz-credentials.conf` (rétablit le credential que le drop-in LXC de Proxmox vide).
- `/etc/nginx/conf.d/lavande.conf`.

```bash
systemctl daemon-reload && systemctl enable --now lavande-server
nginx -t && systemctl reload nginx
```

## DNS, certificat, cohabitation

`lavande.int.lanro.eu` → `192.168.5.180` : dnsmasq OPNsense (Grenoble) et Cloudflare via `/usr/local/sbin/cf-internal-dns.py` sur VPSionos. Le wildcard `*.int.lanro.eu` déjà en place couvre le nom, et son hook de renouvellement pousse déjà vers `/etc/nginx/tls`. `lavande-sync` (8787, `synchrolavande.int.lanro.eu`) reste intact : `lavande-server` n'écoute que sur 8795 loopback, seul nginx 443 est exposé, en LAN `192.168.5.0/24` uniquement (rich rule firewalld existante).

## Push : ntfy (Phase 3)

`ntfy` 2.38.3 (rpm GitHub) sur le même CT, systemd `ntfy.service` (utilisateur
`ntfy`), `https://ntfy.int.lanro.eu` → nginx → `127.0.0.1:8796`. Configs
versionnées : `ntfy-server.yml` (`/etc/ntfy/server.yml`) et `ntfy.conf`
(`/etc/nginx/conf.d/ntfy.conf`). DNS : Cloudflare (`cf-internal-dns.py` sur
VPSionos) + host-record dnsmasq SLP. Pas d'auth ntfy : topics = aléas par
appareil, exposition LAN/VPN uniquement (même modèle que le reste). Le
serveur Lavande publie un wake-up ping sans contenu ; l'appareil réveille sa
synchro et lit `/api/widget/summary`.

## Sauvegardes (Phase 6)

`lavande-backup.timer` (quotidien 03h15, `Persistent=true`) →
`/usr/local/sbin/lavande-backup` (`backup.sh`) : `.backup` SQLite à chaud de
`server.db` + `mail.db`, bundle des configs (`accounts/calendars/decision/llm`,
`secrets.enc` déjà chiffré, `daemon-token`), le tout chiffré **gpg AES256**
(clé `/etc/lavande/backup.key` 0400 root) dans `/var/backups/lavande/` (0700),
rotation 14 jours. Paquets requis : `sqlite`, `gnupg2`, `tar`. Restauration :
`gpg --decrypt --passphrase-file /etc/lavande/backup.key <fichier> | tar xzf -`.
La clé de sauvegarde est à copier hors du CT (gestionnaire de mots de passe).

## Auth et vérifications

Trois portes derrière la même garde : session Webmail (cookie OIDC Authentik,
Phase 2a), jeton d'appareil `lvd_…` (appairage par code QR/6 caractères depuis
Réglages → Sécurité → Appareils connectés, Phase 2b), et le jeton `daemon-token`
(Bearer, Phase 1) conservé pour le harness `--remote` et l'exploitation. Depuis
le PC, jeton du CT copié dans `~/.local/share/lavande-remote/daemon-token`
(0600) — lu par défaut en mode `--remote` ; `LAVANDE_MAIL_DATA_DIR` explicite
prime :

```bash
npm run dev:server -- --remote https://lavande.int.lanro.eu --port 1430
systemctl status lavande-server
curl -k https://lavande.int.lanro.eu/api/health   # depuis le LAN
journalctl -u lavande-server -n 50
```
