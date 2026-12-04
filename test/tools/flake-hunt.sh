#!/usr/bin/env bash
# Flake hunt (S05 design section 7): run the full suite N times, optionally under CPU stress. Each failing run's TAP is
# kept in $OUT; at the end, the failing test names are printed with their counts across runs.
#
#   test/tools/flake-hunt.sh [N]                 N runs (default 30)
#   OUT=/some/dir test/tools/flake-hunt.sh 10    keep failing TAP in /some/dir (default: $SCRATCHPAD, else $TMPDIR, else /tmp,
#                                                 in a new flake-hunt-<time> folder)
#   NOSTRESS=1 test/tools/flake-hunt.sh 10       no CPU stress (default: one busy loop per CPU while the runs go)
#
# Also flags runs whose "# tests" count differs from the others: a lost report (see the frontend flush note in
# test/frontend.test.js) shows up as fewer tests with exit 0.
# Exit status: 0 when every run passed, 1 when any run failed, 2 on bad arguments.
set -u

case "${1:-30}" in
  ''|*[!0-9]*) echo "usage: $0 [N]   (N a positive integer, default 30)" >&2; exit 2 ;;
esac
N="${1:-30}"
if [ "$N" -lt 1 ]; then echo "N must be at least 1" >&2; exit 2; fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE="${SCRATCHPAD:-${TMPDIR:-/tmp}}"
OUT="${OUT:-$BASE/flake-hunt-$(date +%Y%m%d-%H%M%S)}"
mkdir -p "$OUT" || { echo "cannot create $OUT" >&2; exit 2; }

STRESS=()
start_stress() {
  [ -n "${NOSTRESS:-}" ] && return 0
  local cpus i
  cpus="$(nproc 2>/dev/null || echo 2)"
  for i in $(seq "$cpus"); do
    ( while :; do :; done ) &
    STRESS+=("$!")
  done
}
stop_stress() {
  local p
  for p in "${STRESS[@]:-}"; do
    [ -n "$p" ] && kill "$p" 2>/dev/null
  done
  STRESS=()
}
trap stop_stress EXIT INT TERM

start_stress
[ -n "${NOSTRESS:-}" ] && echo "no CPU stress" || echo "CPU stress: ${#STRESS[@]} busy loops"
echo "runs: $N   failing TAP goes to: $OUT"

passed=0
failed=0
declare -A names=()
declare -A counts=()
ran=0
for i in $(seq 1 "$N"); do
  tap="$OUT/run-$(printf '%03d' "$i").tap"
  (cd "$ROOT" && npm test) > "$tap" 2>&1
  rc=$?
  ran=$((ran + 1))
  summary="$(grep -E '^# (tests|pass|fail|cancelled) ' "$tap" | awk '{printf "%s=%s ", substr($2,1), $3}')"
  counts[$i]="$(grep -E '^# tests ' "$tap" | awk '{print $3}')"
  if [ "$rc" -ne 0 ] || grep -Eq '^# (fail|cancelled) [1-9]' "$tap"; then
    failed=$((failed + 1))
    bad="$(grep -E '^ *not ok [0-9]+ - ' "$tap" | sed -E 's/^ *not ok [0-9]+ - //' | sort -u)"
    [ -z "$bad" ] && bad="(no named failure; npm test exited $rc)"
    while IFS= read -r n; do
      [ -n "$n" ] && names["$n"]=$(( ${names["$n"]:-0} + 1 ))
    done <<< "$bad"
    echo "run $i: FAIL (exit $rc) ${summary}-> $tap"
  else
    passed=$((passed + 1))
    rm -f "$tap" # only failing runs keep their TAP (a short # tests count is still flagged below)
    echo "run $i: ok ${summary}"
  fi
done
stop_stress

echo
echo "== $ran runs: $passed passed, $failed failed"
if [ "${#names[@]}" -gt 0 ]; then
  echo "== failing tests (count of failing runs):"
  for n in "${!names[@]}"; do printf '%4d  %s\n' "${names[$n]}" "$n"; done | sort -rn
else
  echo "== no failing tests"
fi
distinct="$(printf '%s\n' "${counts[@]}" | sort -u | wc -l)"
if [ "$distinct" -gt 1 ]; then
  echo "== WARNING: the # tests count differed between runs: $(printf '%s\n' "${counts[@]}" | sort | uniq -c | tr -s ' ' | tr '\n' ' ')"
fi
[ "$failed" -eq 0 ]
