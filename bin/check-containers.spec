#!/usr/bin/env bash

# Tests a copy of bin/check-containers in a temporary directory, against
# stub docker and notify: nothing is mailed, and the real state files are
# not touched. Needs bash 4+ and GNU timeout.

# The conditions are eval'd by check(): the single quotes are meant,
# and the variables only they read are not unused.
# shellcheck disable=SC2016,SC2034

set -uo pipefail

unset MAKE_DEBUG CHECK_CONTAINERS_FORCE CHECK_CONTAINERS_REMIND

bin_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
failures=0

main() {
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  make_stubs

  test_all_running
  test_other_project_down
  test_other_project_unhealthy
  test_both_projects_down
  test_other_project_unreadable

  echo
  if ((failures == 0)); then
    echo "ALL PASS"
  else
    echo "$failures FAILED"
    exit 1
  fi
}

test_all_running() {
  reset
  run_check
  run_check
  check "all running: no mail" '[ ! -e "$mail" ]'

  CHECK_CONTAINERS_FORCE=1 run_check
  check "boot check: subject" 'grep -qx "Subject: RES boot check: all containers running" "$mail"'
  check "boot check: a table per project" 'grep -qx "RES" "$mail" && grep -qx "Gazde.md" "$mail"'
}

test_other_project_down() {
  reset
  echo api >"$tmp/gazde.running"

  run_check
  check "gazde down: first sample is quiet" '[ ! -e "$mail" ]'

  run_check
  check "gazde down: subject" 'grep -qx "Subject: RES containers NOT RUNNING" "$mail"'
  check "gazde down: names the project" 'grep -qx "Gazde.md: web" "$mail"'
  check "gazde down: nothing else is missing" '[ "$(grep -cE "^(RES|Gazde.md): " "$mail")" = 1 ]'

  rm "$mail"
  run_check
  check "gazde down: not repeated" '[ ! -e "$mail" ]'

  printf '%s\n' web api >"$tmp/gazde.running"
  run_check
  check "gazde back: recovery" 'grep -qx "Subject: RES containers recovered" "$mail"'
}

test_other_project_unhealthy() {
  reset
  echo "web unhealthy" >"$tmp/gazde.health"
  run_check
  run_check
  check "gazde unhealthy: subject" 'grep -qx "Subject: RES containers UNHEALTHY" "$mail"'
  check "gazde unhealthy: names the project" 'grep -qx "Gazde.md: web (unhealthy)" "$mail"'
}

test_both_projects_down() {
  reset
  : >"$tmp/res.running"
  : >"$tmp/gazde.running"
  run_check
  run_check
  check "both down: lists all" \
    '[ "$(grep -E "^(RES|Gazde.md): " "$mail" | tr "\n" ",")" = "RES: app,RES: logger,Gazde.md: api,Gazde.md: web," ]'
}

test_other_project_unreadable() {
  reset
  rm "$tmp/gazde.expected"
  run_check
  run_check
  check "gazde config fails: alerts" 'grep -q "^Gazde.md: cannot list expected services" "$mail"'
}

reset() {
  rm -rf "$tmp/repo/.tmp" "$mail"
  local names
  names=$(printf '%s\n' logger app)
  echo "$names" | tee "$tmp/res.expected" >"$tmp/res.running"
  names=$(printf '%s\n' web api)
  echo "$names" | tee "$tmp/gazde.expected" >"$tmp/gazde.running"
  : >"$tmp/res.health"
  : >"$tmp/gazde.health"
}

run_check() {
  CHECK_CONTAINERS_DOCKER="$tmp/docker" CHECK_CONTAINERS_NOTIFY="$tmp/notify" \
    STUB_DIR="$tmp" "$tmp/repo/bin/check-containers" >/dev/null
}

make_stubs() {
  mail="$tmp/mail"
  mkdir -p "$tmp/repo/bin" "$tmp/gazde.md"
  cp "$bin_dir/check-containers" "$tmp/repo/bin/"

  # Called as: compose --project-name NAME --project-directory DIR …
  cat >"$tmp/docker" <<'STUB'
#!/usr/bin/env bash
project=$3
[ -d "$5" ] || exit 1
shift 5
case "$*" in
  "config --services") cat "$STUB_DIR/$project.expected" ;;
  "ps --services --status running") cat "$STUB_DIR/$project.running" ;;
  "ps --format "*) cat "$STUB_DIR/$project.health" ;;
  "ps --all "*) echo "SERVICE IMAGE" ;;
  *) exit 1 ;;
esac
STUB

  cat >"$tmp/notify" <<'STUB'
#!/usr/bin/env bash
cat >"$STUB_DIR/mail"
STUB

  chmod +x "$tmp/docker" "$tmp/notify"
}

check() {
  if eval "$2"; then
    echo "ok   $1"
  else
    echo "FAIL $1"
    failures=$((failures + 1))
  fi
}

main "$@"
