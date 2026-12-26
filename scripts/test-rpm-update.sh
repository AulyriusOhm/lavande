#!/usr/bin/env bash
# Usage : scripts/test-rpm-update.sh ancien.rpm nouveau.rpm (deux versions officielles signées).
set -euo pipefail
[[ $# == 2 && -f $1 && -f $2 ]] || { echo "usage : $0 ancien.rpm nouveau.rpm" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
image=${LAVANDE_FEDORA_IMAGE:-}
if [[ -z $image ]]; then
  image=$(docker build -q - <<'DOCKER'
FROM registry.fedoraproject.org/fedora:45
RUN dnf -y --setopt=install_weak_deps=False install gtk3 webkit2gtk4.1 polkit dbus-daemon && dnf clean all
DOCKER
  )
fi

docker run --rm --init -i --network none \
  -v "$(realpath "$1"):/old.rpm:ro" -v "$(realpath "$2"):/new.rpm:ro" \
  -v "$root/src-tauri/scripts/lavande-update-rpm:/helper:ro" \
  -v "$root/src-tauri/keys/lavande-release.asc:/release.asc:ro" \
  "$image" bash -se <<'FEDORA'
set -euo pipefail
export LC_ALL=C
cat /etc/fedora-release
rpm --version
mkdir -p /run/dbus
dbus-uuidgen --ensure=/etc/machine-id
dbus-daemon --system --fork
key=/usr/share/lavande/lavande-release.asc
helper=/usr/libexec/lavande-update-rpm
fingerprint=aa96e189d4444573be20965894afc143ffa18d0c
rpmkeys --import /release.asc
rpmkeys --checksig /old.rpm /new.rpm
target=$(rpm -qp --qf '%{VERSION}-%{RELEASE}' /new.rpm)
rpm -U /old.rpm
rpmkeys --delete "$fingerprint"
if rpm -U /new.rpm 2>/tmp/error; then exit 1; fi
grep NOKEY /tmp/error
install -Dm755 /helper "$helper"
install -Dm644 /release.asc "$key"
reject() {
  local status=0
  pkexec --disable-internal-agent "$helper" < "$1" || status=$?
  [[ $status == "$2" ]] || { echo "attendu : $2, obtenu : $status"; exit 1; }
  if rpmkeys --list | grep -qi "$fingerprint"; then exit 1; fi
}
printf '\n' >> "$key"
reject /new.rpm 12
install -m644 /release.asc "$key"
cp /new.rpm /corrupt.rpm
truncate -s -64 /corrupt.rpm
reject /corrupt.rpm 14
cat /new.rpm | pkexec --disable-internal-agent "$helper"
rpmkeys --checksig /new.rpm
rpmkeys --list | grep -i "$fingerprint"
[[ $(rpm -q --qf '%{VERSION}-%{RELEASE}' lavande) == "$target" ]]
if compgen -G '/var/tmp/lavande-rpm.*' >/dev/null; then exit 1; fi
rpm -q lavande
FEDORA
