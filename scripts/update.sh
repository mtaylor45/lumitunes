#!/usr/bin/env bash
# Update Lumitunes: pull the latest commits, rebuild the image and restart the container.
#
#   scripts/update.sh            update if the branch on GitHub has new commits (or the running build is older)
#   scripts/update.sh --force    rebuild and restart even when nothing changed
#   scripts/update.sh --check    only report whether an update is available; change nothing
#
# Run it by hand on the host, or let the web UI do it: scripts/install-updater.sh installs a systemd path unit that
# runs this script when the app writes data/update-request.json (About > Update).
#
# Progress goes to data/update-status.json (the About page reads it) and the full output to data/update.log.
# While the image builds, the running Lumitunes keeps playing; only the restart at the end interrupts it
# (usually 5-15 seconds). If the build fails, the old container keeps running.
#
# Settings (environment): REPO_DIR (default: this checkout), DATA_DIR (default: $REPO_DIR/data),
# LUMITUNES_UPDATE_BRANCH (main), LUMITUNES_UPDATE_REMOTE (origin), LUMITUNES_SERVICE (lumitunes),
# HEALTH_TIMEOUT seconds to wait for the new container (120).
set -Eeuo pipefail

FORCE=0
CHECK_ONLY=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --check) CHECK_ONLY=1 ;;
    -h|--help) sed -n '2,19p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

REPO_DIR="${REPO_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
DATA_DIR="${DATA_DIR:-$REPO_DIR/data}"
BRANCH="${LUMITUNES_UPDATE_BRANCH:-main}"
REMOTE="${LUMITUNES_UPDATE_REMOTE:-origin}"
SERVICE="${LUMITUNES_SERVICE:-lumitunes}"
HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-120}"
STATUS="$DATA_DIR/update-status.json"
REQUEST="$DATA_DIR/update-request.json"
LOG="$DATA_DIR/update.log"

mkdir -p "$DATA_DIR"
# A request is consumed as soon as the helper runs, before anything can fail, so the systemd path unit
# (PathExists) never re-triggers on the same request.
rm -f "$REQUEST"

exec 9>"$DATA_DIR/.update.lock"
if ! flock -n 9; then echo "Another update is already running." >&2; exit 75; fi

cd "$REPO_DIR"

# ------------------------------------------------------------------ status file (JSON, written atomically)
json_str() { # one JSON string from $1: escapes \ and ", drops other control characters
  local s=${1//\\/\\\\}
  s=${s//\"/\\\"}
  s=$(printf '%s' "$s" | tr '\t' ' ' | tr -d '\000-\037')
  printf '"%s"' "$s"
}
STARTED_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
FROM=""
TO=""
STEP="start"
write_status() { # state message [finished]
  local state=$1 message=$2 finished=${3:-} tmp="$STATUS.tmp.$$" log='[]'
  if [ -s "$LOG" ]; then
    log="[$(tail -n 30 "$LOG" | while IFS= read -r l; do printf '%s,' "$(json_str "$l")"; done | sed 's/,$//')]"
  fi
  {
    printf '{"state":%s,"step":%s,"message":%s,' "$(json_str "$state")" "$(json_str "$STEP")" "$(json_str "$message")"
    printf '"startedAt":%s,"finishedAt":%s,' "$(json_str "$STARTED_AT")" "$([ -n "$finished" ] && json_str "$(date -u +%Y-%m-%dT%H:%M:%SZ)" || echo null)"
    printf '"from":%s,"to":%s,"log":%s}\n' "$([ -n "$FROM" ] && json_str "$FROM" || echo null)" "$([ -n "$TO" ] && json_str "$TO" || echo null)" "$log"
  } > "$tmp"
  chmod 0644 "$tmp"
  mv -f "$tmp" "$STATUS"
}
step() { STEP=$1; echo "== $2"; [ "$CHECK_ONLY" = 1 ] || write_status running "$2"; }
fail() { echo "!! $1" >&2; [ "$CHECK_ONLY" = 1 ] || write_status failed "$1" finished; exit 1; }
trap 'fail "Unexpected error during \"$STEP\" (line $LINENO). See data/update.log."' ERR

# Keep this run's output in the log (the previous run is kept as update.log.1).
if [ "$CHECK_ONLY" = 0 ]; then
  [ -f "$LOG" ] && mv -f "$LOG" "$LOG.1"
  exec > >(tee -a "$LOG") 2>&1
fi
echo "Lumitunes update started $STARTED_AT in $REPO_DIR (branch $BRANCH)"

# ------------------------------------------------------------------ preflight
step preflight "Checking the checkout and Docker"
git rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "$REPO_DIR is not a git checkout."
current_branch="$(git symbolic-ref --quiet --short HEAD || true)"
[ "$current_branch" = "$BRANCH" ] || fail "The checkout is on \"${current_branch:-a detached HEAD}\", not \"$BRANCH\". Switch it with: git checkout $BRANCH"
if ! git diff --quiet HEAD --; then
  changed="$(git diff --name-only HEAD -- | tr '\n' ' ' | sed 's/ $//')"
  case " $changed " in
    *" docker-compose.yml "*) fail "docker-compose.yml has local edits, which would block every update. Move your settings (music folder, TZ, token) into docker-compose.override.yml (see docker-compose.override.example.yml), then undo the edits: git checkout docker-compose.yml" ;;
    *) fail "The checkout has local changes to: $changed. Commit or stash them first (git status shows them)." ;;
  esac
fi
if docker compose version >/dev/null 2>&1; then COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then COMPOSE=(docker-compose)
else fail "Docker Compose was not found."
fi
"${COMPOSE[@]}" config --services 2>/dev/null | grep -qx "$SERVICE" || fail "docker-compose.yml has no service \"$SERVICE\"."

# ------------------------------------------------------------------ fetch
step fetch "Fetching $REMOTE/$BRANCH"
FROM="$(git rev-parse HEAD)"
git fetch --quiet "$REMOTE" "$BRANCH" || fail "Couldn't fetch $REMOTE/$BRANCH. Check the server's internet connection."
TO="$(git rev-parse FETCH_HEAD)"
running_rev() {
  local id
  id="$("${COMPOSE[@]}" ps -q "$SERVICE" 2>/dev/null | head -n1 || true)"
  [ -n "$id" ] || return 0
  docker inspect -f '{{ index .Config.Labels "org.opencontainers.image.revision" }}' "$id" 2>/dev/null || true
}
RUNNING="$(running_rev)"
echo "checkout: $FROM  remote: $TO  running: ${RUNNING:-unknown}"

if [ "$CHECK_ONLY" = 1 ]; then
  if [ "$FROM" != "$TO" ]; then echo "Update available: $(git rev-list --count "$FROM..$TO") new commit(s)."; git log --oneline "$FROM..$TO" | head -n 20; exit 0; fi
  if [ "$RUNNING" != "$TO" ]; then echo "The checkout is current, but the running container was built from ${RUNNING:-an unknown commit}. Run without --check to rebuild."; exit 0; fi
  echo "Up to date."; exit 0
fi

if [ "$FROM" = "$TO" ] && [ "$RUNNING" = "$TO" ] && [ "$FORCE" = 0 ]; then
  STEP=done
  write_status done "Already up to date." finished
  echo "Already up to date."
  exit 0
fi

# ------------------------------------------------------------------ pull
if [ "$FROM" != "$TO" ]; then
  step pull "Pulling $(git rev-list --count "$FROM..$TO") new commit(s)"
  git merge --ff-only --quiet "$TO" || fail "The checkout has commits that aren't on $REMOTE/$BRANCH, so it can't fast-forward. Resolve it by hand."
fi

# ------------------------------------------------------------------ build
step build "Building the new image (Lumitunes keeps running meanwhile)"
export GIT_COMMIT="$TO"
BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
export BUILT_AT
"${COMPOSE[@]}" build "$SERVICE" || fail "The image build failed. Lumitunes is still running the previous version."

# ------------------------------------------------------------------ restart
step restart "Restarting Lumitunes"
"${COMPOSE[@]}" up -d --no-deps "$SERVICE" || fail "Docker couldn't start the new container."

step verify "Waiting for Lumitunes to answer"
deadline=$((SECONDS + HEALTH_TIMEOUT))
until "${COMPOSE[@]}" exec -T "$SERVICE" sh -c 'wget -qO- --header "Authorization: Bearer ${LUMITUNES_TOKEN:-}" "http://127.0.0.1:${PORT:-8080}/api/health"' >/dev/null 2>&1; do
  [ "$SECONDS" -lt "$deadline" ] || fail "The new container didn't answer within ${HEALTH_TIMEOUT}s. Check: docker compose logs $SERVICE"
  sleep 2
done
RUNNING="$(running_rev)"
[ "$RUNNING" = "$TO" ] || fail "The running container reports build ${RUNNING:-unknown}, expected $TO."

STEP=done
write_status done "Updated to ${TO:0:7}." finished
echo "Done: Lumitunes is running ${TO:0:7}."
