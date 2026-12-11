#!/usr/bin/env bash
# Install the host update helper, so About > Update in the web UI can update Lumitunes.
#
#   sudo scripts/install-updater.sh              install (or reinstall) and start watching for requests
#   sudo scripts/install-updater.sh --uninstall  remove it; the Update button then explains how to install it
#
# What it installs (Linux with systemd):
#   /etc/systemd/system/lumitunes-update.path     watches data/update-request.json
#   /etc/systemd/system/lumitunes-update.service  runs scripts/update.sh once per request, as the checkout's owner
# and writes data/updater.json, which tells the app the helper is there.
#
# The container gets no Docker access: it only writes the request file. The update runs on the host as the user who
# owns this checkout, who must be able to run docker (be in the "docker" group).
# Settings (environment): DATA_DIR (default: <checkout>/data, the folder docker-compose.yml mounts at /data),
# UPDATE_USER (default: the checkout's owner).
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DATA_DIR="${DATA_DIR:-$REPO_DIR/data}"
UNIT_DIR=/etc/systemd/system
NAME=lumitunes-update

die() { echo "install-updater: $1" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "run it with sudo: sudo $0 $*"
command -v systemctl >/dev/null 2>&1 || die "systemd was not found. On other systems, run scripts/update.sh by hand (or from cron)."

if [ "${1:-}" = "--uninstall" ]; then
  systemctl disable --now "$NAME.path" 2>/dev/null || true
  rm -f "$UNIT_DIR/$NAME.path" "$UNIT_DIR/$NAME.service" "$DATA_DIR/updater.json"
  systemctl daemon-reload
  echo "Removed the Lumitunes update helper."
  exit 0
fi
[ -z "${1:-}" ] || die "unknown option: $1 (use --uninstall to remove)"

OWNER="${UPDATE_USER:-$(stat -c %U "$REPO_DIR")}"
[ "$OWNER" != root ] || die "the checkout is owned by root. Set UPDATE_USER to the user who should run updates."
id "$OWNER" >/dev/null 2>&1 || die "user \"$OWNER\" does not exist."
runas() { runuser -u "$OWNER" -- "$@"; }

runas git -C "$REPO_DIR" rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "$REPO_DIR is not a git checkout that $OWNER can read."
runas docker info >/dev/null 2>&1 || die "$OWNER can't run docker. Add them to the docker group (sudo usermod -aG docker $OWNER), log out and in, then run this again."
mkdir -p "$DATA_DIR"
runas test -w "$DATA_DIR" || die "$OWNER can't write to $DATA_DIR. The app (user id 1000 in the container) and $OWNER both need write access, for example: sudo chown $OWNER $DATA_DIR"
chmod +x "$REPO_DIR/scripts/update.sh"

cat > "$UNIT_DIR/$NAME.service" <<EOF
[Unit]
Description=Lumitunes update (pull, rebuild, restart)
After=docker.service network-online.target
Wants=network-online.target

[Service]
Type=oneshot
User=$OWNER
WorkingDirectory=$REPO_DIR
Environment=REPO_DIR=$REPO_DIR
Environment=DATA_DIR=$DATA_DIR
ExecStart=$REPO_DIR/scripts/update.sh
TimeoutStartSec=45min
EOF

cat > "$UNIT_DIR/$NAME.path" <<EOF
[Unit]
Description=Watch for Lumitunes update requests from the web UI

[Path]
PathExists=$DATA_DIR/update-request.json
Unit=$NAME.service

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now "$NAME.path"

printf '{"installed":true,"installedAt":"%s","user":"%s"}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$OWNER" > "$DATA_DIR/updater.json"
chown "$OWNER" "$DATA_DIR/updater.json"
chmod 0644 "$DATA_DIR/updater.json"

echo "Installed. About > Update in the web UI now updates Lumitunes."
echo "Watch a run with: journalctl -u $NAME.service -f   (or read $DATA_DIR/update.log)"
