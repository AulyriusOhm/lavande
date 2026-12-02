#!/usr/bin/env bash
# Sauvegarde quotidienne de lavande-server (plan client-serveur §9).
#
# - .backup SQLite à chaud de server.db et mail.db (WAL sûr, pas de copie brute)
# - bundle des configs (accounts/calendars/decision/llm + secrets.enc déjà chiffré)
# - bundle chiffré (gpg symétrique AES256, clé /etc/lavande/backup.key 0400 root)
# - rotation 14 jours, répertoire 0700 root
#
# Installé : /usr/local/sbin/lavande-backup, lavande-backup.service + .timer.
set -euo pipefail

DATA_DIR="${LAVANDE_SERVER_DATA_DIR:-/var/lib/lavande-server}"
DEST="${LAVANDE_BACKUP_DIR:-/var/backups/lavande}"
KEY="${LAVANDE_BACKUP_KEY:-/etc/lavande/backup.key}"
RETENTION_DAYS="${LAVANDE_BACKUP_RETENTION:-14}"
STAMP="$(date +%Y%m%d-%H%M%S)"

install -d -m 0700 "$DEST"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# .backup à chaud : cohérent même si le serveur écrit (WAL).
for db in server mail; do
  if [ -f "$DATA_DIR/$db.db" ]; then
    sqlite3 "$DATA_DIR/$db.db" ".backup '$WORK/$db.db'"
  fi
done

# Configs présentes (secrets.enc est déjà chiffré par le coffre ; le reste est du
# réglage). On ne sauve que ce qui existe : un serveur neuf n'a pas tout.
configs=()
for name in accounts.json calendars.json decision.json llm.json secrets.enc daemon-token; do
  [ -f "$DATA_DIR/$name" ] && configs+=("$name")
done
if [ "${#configs[@]}" -gt 0 ]; then
  tar czf "$WORK/configs.tar.gz" -C "$DATA_DIR" "${configs[@]}"
fi

# Bundle chiffré (clé symétrique root). Sans clé, on refuse plutôt que d'écrire
# des réglages en clair.
if [ ! -f "$KEY" ]; then
  echo "lavande-backup : clé absente ($KEY), abandon" >&2
  exit 1
fi
bundle=()
[ -f "$WORK/server.db" ] && bundle+=(server.db)
[ -f "$WORK/mail.db" ] && bundle+=(mail.db)
[ -f "$WORK/configs.tar.gz" ] && bundle+=(configs.tar.gz)
if [ "${#bundle[@]}" -eq 0 ]; then
  echo "lavande-backup : aucune donnée à sauvegarder dans $DATA_DIR" >&2
  exit 1
fi
tar czf - -C "$WORK" "${bundle[@]}" | \
  gpg --batch --yes --symmetric --cipher-algo AES256 --passphrase-file "$KEY" \
    -o "$DEST/lavande-$STAMP.tar.gz.gpg"
chmod 0600 "$DEST/lavande-$STAMP.tar.gz.gpg"

# Rotation.
find "$DEST" -name 'lavande-*.tar.gz.gpg' -mtime "+$RETENTION_DAYS" -delete

echo "lavande-backup : $DEST/lavande-$STAMP.tar.gz.gpg ($(du -h "$DEST/lavande-$STAMP.tar.gz.gpg" | cut -f1))"