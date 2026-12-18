#!/usr/bin/env bash
# Récupère l'installeur Windows NSIS (Lavande_<version>_x64-setup.exe) depuis
# GitHub Actions (miroir AulyriusOhm/lavande) dans artifacts/windows/.
#
#   bash scripts/fetch-windows-artifact.sh               # version courante
#   bash scripts/fetch-windows-artifact.sh 0.7.0 --wait  # attend le build CI
#
# Lit le token GitHub depuis $GITHUB_TOKEN ou ~/.config/lavande/github-token
# (permissions 0600, jamais committé dans le dépôt).
set -euo pipefail
cd "$(dirname "$0")/.."

REPO="AulyriusOhm/lavande"
WORKFLOW="windows.yml"
TOKEN_FILE="${LAVANDE_GITHUB_TOKEN_FILE:-$HOME/.config/lavande/github-token}"

die() {
  echo "fetch-windows-artifact : $*" >&2
  exit 1
}

VERSION=""
WAIT=0
MAX_WAIT_SECS=1200

while [ $# -gt 0 ]; do
  case "$1" in
    --wait)
      WAIT=1
      shift
      ;;
    -h|--help)
      echo "usage : bash scripts/fetch-windows-artifact.sh [VERSION] [--wait]"
      exit 0
      ;;
    *)
      [ -z "$VERSION" ] || die "version donnée deux fois : $1"
      VERSION="$1"
      shift
      ;;
  esac
done

VERSION="${VERSION:-$(python3 -c 'import json; print(json.load(open("src-tauri/tauri.conf.json"))["version"])')}"
[ -n "$VERSION" ] || die "version introuvable"

TOKEN="${GITHUB_TOKEN:-}"
if [ -z "$TOKEN" ] && [ -r "$TOKEN_FILE" ]; then
  TOKEN="$(tr -d '[:space:]' < "$TOKEN_FILE")"
fi
[ -n "$TOKEN" ] || die "token GitHub absent (définir GITHUB_TOKEN ou écrire $TOKEN_FILE)"

TARGET="artifacts/windows/Lavande_${VERSION}_x64-setup.exe"
mkdir -p artifacts/windows

# Le jeton ne passe jamais par argv (`ps` est lisible) : en-tête dans un fichier
# temporaire 0600 passé à curl par -K.
AUTH_CONFIG="$(mktemp /tmp/lavande-gh-auth-XXXXXX)"
chmod 600 "$AUTH_CONFIG"
TMP_PATHS=()
cleanup() {
  rm -f "$AUTH_CONFIG"
  [ ${#TMP_PATHS[@]} -eq 0 ] || rm -rf "${TMP_PATHS[@]}"
}
trap cleanup EXIT
{
  printf 'header = "Accept: application/vnd.github+json"\n'
  printf 'header = "Authorization: Bearer %s"\n' "${TOKEN//\"/\\\"}"
} > "$AUTH_CONFIG"

api_get() {
  curl -fsSL -K "$AUTH_CONFIG" "$1"
}

try_download_from_run() {
  local run_id="$1"
  local artifact_url
  artifact_url="$(api_get "https://api.github.com/repos/$REPO/actions/runs/$run_id/artifacts" | python3 -c '
import sys, json
for a in json.load(sys.stdin).get("artifacts", []):
    if a.get("name") == "lavande-windows-x64" and not a.get("expired"):
        print(a["archive_download_url"])
        break
')"
  [ -n "$artifact_url" ] || return 1

  local tmp_zip tmp_dir
  tmp_zip="$(mktemp /tmp/lavande-win-XXXXXX.zip)"
  tmp_dir="$(mktemp -d /tmp/lavande-win-XXXXXX)"
  TMP_PATHS+=("$tmp_zip" "$tmp_dir")
  if curl -fsSL -K "$AUTH_CONFIG" "$artifact_url" -o "$tmp_zip"; then
    unzip -oq "$tmp_zip" -d "$tmp_dir"
    if [ -f "$tmp_dir/Lavande_${VERSION}_x64-setup.exe" ]; then
      mv -f "$tmp_dir/Lavande_${VERSION}_x64-setup.exe" "$TARGET"
      rm -rf "$tmp_zip" "$tmp_dir"
      return 0
    fi
  fi
  rm -rf "$tmp_zip" "$tmp_dir"
  return 1
}

deadline=$(( $(date +%s) + MAX_WAIT_SECS ))
while true; do
  runs_json="$(api_get "https://api.github.com/repos/$REPO/actions/workflows/$WORKFLOW/runs?per_page=8")"

  # 1. Essaye les runs déjà terminés avec succès (du plus récent au plus ancien).
  success_ids="$(printf '%s' "$runs_json" | python3 -c '
import sys, json
for r in json.load(sys.stdin).get("workflow_runs", []):
    if r.get("status") == "completed" and r.get("conclusion") == "success":
        print(r["id"])
')"
  for run_id in $success_ids; do
    if try_download_from_run "$run_id"; then
      echo "fetch-windows-artifact : $TARGET prêt (run $run_id)"
      ls -lh "$TARGET"
      exit 0
    fi
  done

  if [ "$WAIT" -ne 1 ]; then
    die "aucun artifact Lavande_${VERSION}_x64-setup.exe trouvé sur GitHub Actions (relancer avec --wait après le push)"
  fi

  # 2. Vérifie s'il y a un run en cours/en attente.
  in_progress="$(printf '%s' "$runs_json" | python3 -c '
import sys, json
for r in json.load(sys.stdin).get("workflow_runs", []):
    if r.get("status") in ("queued", "in_progress", "waiting"):
        print(r["id"], r["status"])
        break
')"
  now="$(date +%s)"
  if [ "$now" -ge "$deadline" ]; then
    die "délai dépassé (${MAX_WAIT_SECS}s) en attendant Lavande_${VERSION}_x64-setup.exe"
  fi
  if [ -n "$in_progress" ]; then
    echo "fetch-windows-artifact : build Windows en cours ($in_progress), nouvelle vérification dans 20 s…"
  else
    echo "fetch-windows-artifact : en attente du déclenchement du miroir GitHub pour $VERSION (20 s)…"
  fi
  sleep 20
done
