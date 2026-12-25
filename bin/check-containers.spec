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
  test_down
  test_unhealthy
  test_all_down
  test_config_fails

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
  check "boot check: the ps table" 'grep -qx "SERVICE IMAGE" "$mail"'
}

test_down() {
  reset
  echo logger >"$tmp/running"

  run_check
  check "app down: first sample is quiet" '[ ! -e "$mail" ]'

  run_check
  check "app down: subject" 'grep -qx "Subject: RES containers NOT RUNNING" "$mail"'
  check "app down: names it" 'grep -qx "app" "$mail"'
  check "app down: nothing else is missing" '! grep -qx "logger" "$mail"'

  rm "$mail"
  run_check
  check "app down: not repeated" '[ ! -e "$mail" ]'

  printf '%s\n' logger app >"$tmp/running"
  run_check
  check "app back: recovery" 'grep -qx "Subject: RES containers recovered" "$mail"'
}

test_unhealthy() {
  reset
  echo "app unhealthy" >"$tmp/health"
  run_check
  run_check
  check "app unhealthy: subject" 'grep -qx "Subject: RES containers UNHEALTHY" "$mail"'
  check "app unhealthy: names it" 'grep -qx "app (unhealthy)" "$mail"'
}

test_all_down() {
  reset
  : >"$tmp/running"
  run_check
  run_check
  check "all down: lists all" '[ "$(grep -xE "app|logger" "$mail" | tr "\n" ",")" = "app,logger," ]'
}

test_config_fails() {
  reset
  rm "$tmp/expected"
  run_check
  run_check
  check "config fails: alerts" 'grep -q "^cannot list expected services" "$mail"'
}

reset() {
  rm -rf "$tmp/repo/.tmp" "$mail"
  printf '%s\n' logger app | tee "$tmp/expected" >"$tmp/running"
  : >"$tmp/health"
}

run_check() {
  CHECK_CONTAINERS_DOCKER="$tmp/docker" CHECK_CONTAINERS_NOTIFY="$tmp/notify" \
    STUB_DIR="$tmp" "$tmp/repo/bin/check-containers" >/dev/null
}

make_stubs() {
  mail="$tmp/mail"
  mkdir -p "$tmp/repo/bin"
  cp "$bin_dir/check-containers" "$tmp/repo/bin/"

  # Called as: compose --project-name NAME …
  cat >"$tmp/docker" <<'STUB'
#!/usr/bin/env bash
shift 3
case "$*" in
  "config --services") cat "$STUB_DIR/expected" ;;
  "ps --services --status running") cat "$STUB_DIR/running" ;;
  "ps --format "*) cat "$STUB_DIR/health" ;;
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
