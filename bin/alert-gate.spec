#!/usr/bin/env bash

# Tests bin/alert-gate, and bin/notify's use of it, against a throwaway
# state directory and a stub msmtp: nothing is mailed, and prod's
# counts are not touched.
#
# Needs Linux, as prod is: flock and GNU date -d are not on macOS.
# There, run it in a container:
#
#   docker run --rm -v "$PWD":/repo:ro ubuntu:22.04 /repo/bin/alert-gate.spec

# The conditions are eval'd by check(): the single quotes are meant,
# and the variables only they read are not unused.
# shellcheck disable=SC2016,SC2034

set -uo pipefail

bin=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
gate=$bin/alert-gate
failures=0

main() {
  test_per_subject_limit
  test_overall_limit
  test_window_expiry
  test_note_format
  test_empty_input
  test_concurrent_calls
  test_notify

  echo
  if ((failures == 0)); then
    echo "ALL PASS"
  else
    echo "$failures FAILED"
    exit 1
  fi
}

test_per_subject_limit() {
  fresh_state 5 30 600

  local out status

  for i in 1 2 3 4; do message "RES flood" "n$i" | "$gate" msmtp >/dev/null; done
  out=$(message "RES flood" n5 | "$gate" msmtp)
  status=$?
  check "5th passes" '[ $status -eq 0 ] && grep -q "^n5$" <<<"$out"'
  check "5th carries the limit warning" 'grep -q "5 alerts with this subject" <<<"$out"'

  out=$(message "RES flood" n6 | "$gate" msmtp)
  status=$?
  check "6th held with 75" '[ $status -eq 75 ]'
  check "held prints nothing" '[ -z "$out" ]'
  check "held body on disk" 'grep -q "^n6$" "$ALERT_GATE_DIR/msmtp/held/res-flood.log"'
  check "hold reason logged" 'grep -q "per-subject limit of 5" "$ALERT_GATE_DIR/msmtp/held/res-flood.log"'

  out=$(message "RES other" o1 | "$gate" msmtp)
  status=$?
  check "other subject still passes" '[ $status -eq 0 ]'
  check "held alerts reported on the next mail" 'grep -q "held 1 alert(s)" <<<"$out" && grep -q "1 res-flood.log" <<<"$out"'
  check "pending cleared after the report" '[ ! -s "$ALERT_GATE_DIR/msmtp/held/pending" ]'

  out=$(message "RES other" o2 | "$gate" msmtp)
  check "no repeated report" '! grep -q "alert-gate held" <<<"$out"'

  check "other channel counts apart" 'message "RES flood" n7 | "$gate" ssmtp >/dev/null'
}

test_overall_limit() {
  fresh_state 5 3 600

  local out status

  message "RES a" | "$gate" msmtp >/dev/null
  message "RES b" | "$gate" msmtp >/dev/null
  out=$(message "RES c" | "$gate" msmtp)
  check "3rd overall carries the warning" 'grep -q "3 alerts in the last 600 s" <<<"$out"'

  message "RES d" | "$gate" msmtp >/dev/null
  status=$?
  check "4th distinct subject held by the overall limit" '[ $status -eq 75 ]'
  check "overall reason logged" 'grep -q "overall limit of 3" "$ALERT_GATE_DIR/msmtp/held/res-d.log"'
}

test_window_expiry() {
  fresh_state 1 30 2

  local out status

  message "RES w" | "$gate" msmtp >/dev/null
  message "RES w" | "$gate" msmtp >/dev/null
  status=$?
  check "held inside the window" '[ $status -eq 75 ]'

  sleep 3
  out=$(message "RES w" again | "$gate" msmtp)
  status=$?
  check "passes after the window, with the report" '[ $status -eq 0 ] && grep -q "held 1 alert" <<<"$out"'
}

test_note_format() {
  fresh_state 1 30 600

  local out

  out=$(printf 'Subject: RES html\nContent-Type: text/html; charset=UTF-8\n\n<pre>x</pre>\n' | "$gate" msmtp)
  check "HTML note wrapped in <pre>" 'grep -q "^<pre>$" <<<"$out" && tail -1 <<<"$out" | grep -q "</pre>$"'

  out=$(message "RES plain" | "$gate" msmtp)
  check "plain-text note not wrapped" '! grep -q "<pre>" <<<"$out" && grep -q "the limit" <<<"$out"'

  out=$(message "RES quiet" | ALERT_GATE_PER_SUBJECT=5 "$gate" msmtp)
  check "no note, message unchanged" '[ "$out" = "$(message "RES quiet")" ]'
}

test_empty_input() {
  fresh_state 5 30 600

  local out status

  out=$(printf '' | "$gate" msmtp)
  status=$?
  check "empty input passes silently, counting nothing" '[ $status -eq 0 ] && [ -z "$out" ] && [ ! -d "$ALERT_GATE_DIR/msmtp" ]'
}

test_concurrent_calls() {
  fresh_state 5 30 600

  local results passed held
  results=$(mktemp -d)

  for i in $(seq 1 20); do
    (
      message "RES burst" "b$i" | "$gate" msmtp >/dev/null
      echo $? >"$results/$i"
    ) &
  done
  wait

  passed=$(grep -lx 0 "$results"/* | wc -l)
  held=$(grep -lx 75 "$results"/* | wc -l)
  check "20 at once: 5 pass, 15 held (got $passed/$held)" '[ $passed -eq 5 ] && [ $held -eq 15 ]'
  check "15 pending" '[ $(wc -l <"$ALERT_GATE_DIR/msmtp/held/pending") -eq 15 ]'
}

test_notify() {
  fresh_state 1 30 600

  local sent stub first second
  sent=$(mktemp)
  stub=$(mktemp)
  printf '#!/bin/sh\ncat >>%s\n' "$sent" >"$stub"
  chmod +x "$stub"

  # Piped to cat because notify only prints when stdout is a terminal.
  message "RES n" first | NOTIFY_MSMTP=$stub "$bin/notify" | cat
  first=${PIPESTATUS[1]}
  message "RES n" second | NOTIFY_MSMTP=$stub "$bin/notify" | cat
  second=${PIPESTATUS[1]}

  check "notify sends the first, with its headers" '[ $first -eq 0 ] && grep -q "^first$" "$sent" && grep -q "^List-Id: " "$sent"'
  check "notify exits 75 on hold, without calling msmtp" '[ $second -eq 75 ] && ! grep -q "^second$" "$sent"'
}

fresh_state() {
  ALERT_GATE_DIR=$(mktemp -d)
  export ALERT_GATE_DIR
  export ALERT_GATE_PER_SUBJECT=$1 ALERT_GATE_OVERALL=$2 ALERT_GATE_WINDOW=$3
}

check() {
  local name=$1 condition=$2

  if eval "$condition"; then
    echo "ok   $name"
  else
    echo "FAIL $name"
    failures=$((failures + 1))
  fi
}

message() {
  printf 'Subject: %s\nFrom: RES <system@feedsubscription.com>\n\n%s\n' "$1" "${2:-body}"
}

main "$@"
