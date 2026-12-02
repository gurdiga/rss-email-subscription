#!/usr/bin/env bash

# Tests bin/notify against stub msmtp and alert-gate: nothing is
# mailed, and the gate's counts are not touched (bin/alert-gate.spec
# covers the gate). Needs no Linux-only tools, so it runs on macOS
# too, as `env -u BASH_ENV bin/notify.spec` where rvm sets BASH_ENV.
#
# Not covered: printing instead of mailing when stdout is a terminal.
# A pty is set up differently on Linux and macOS, and the MAKE_DEBUG
# test goes through the same branch.

# The conditions are eval'd by check(): the single quotes are meant,
# and the variables only they read are not unused.
# shellcheck disable=SC2016,SC2034

set -uo pipefail

# Left over in an interactive shell, MAKE_DEBUG would turn every test
# into a print, and NOTIFY_TO would change the recipient they expect.
unset MAKE_DEBUG NOTIFY_TO

notify=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/notify
failures=0

main() {
  make_stubs

  test_mail_headers
  test_recipient
  test_thread_id
  test_no_reexpansion
  test_whitespace_only
  test_make_debug
  test_msmtp_failure
  test_gate_holds
  test_gate_output_is_mailed

  echo
  if ((failures == 0)); then
    echo "ALL PASS"
  else
    echo "$failures FAILED"
    exit 1
  fi
}

test_mail_headers() {
  run_notify pass <<<"$(message "RES app error: Failed fetching RSS" "the body")"

  check "exits 0" '[ $status -eq 0 ]'
  check "prints nothing" '[ -z "$out" ]'
  check "List-Id" 'grep -qx "List-Id: RES alerts <res-alerts.feedsubscription.com>" "$mail"'
  check "To" 'grep -qx "To: gurdiga@gmail.com" "$mail"'
  check "own headers in the header block, above the caller's" \
    '[ "$(sed "/^$/q" "$mail" | head -5 | cut -d: -f1 | tr "\n" " ")" = "List-Id To In-Reply-To References Subject " ]'
  check "body after the blank line" '[ "$(sed "1,/^$/d" "$mail")" = "the body" ]'
}

test_recipient() {
  run_notify pass <<<"$(message "RES x")"
  check "recipient defaults to gurdiga@gmail.com" '[ "$(cat "$args")" = "gurdiga@gmail.com" ]'

  NOTIFY_TO=someone@example.com run_notify pass <<<"$(message "RES x")"
  check "NOTIFY_TO sets envelope and To" \
    '[ "$(cat "$args")" = "someone@example.com" ] && grep -qx "To: someone@example.com" "$mail"'
}

test_thread_id() {
  run_notify pass <<<"$(message "RES App Error: Failed fetching RSS!")"
  check "thread ID slugged from the subject" \
    'grep -qx "In-Reply-To: <res-app-error-failed-fetching-rss@feedsubscription.com>" "$mail" &&
     grep -qx "References: <res-app-error-failed-fetching-rss@feedsubscription.com>" "$mail"'

  run_notify pass <<<$'From: RES <system@feedsubscription.com>\n\nno subject here'
  check "no subject threads under res-alert" 'grep -qx "In-Reply-To: <res-alert@feedsubscription.com>" "$mail"'
}

test_no_reexpansion() {
  local body='cost $5, $HOME, $(echo injected), `echo injected`'

  run_notify pass <<<"$(message "RES literal" "$body")"
  check "a \$ in the message is mailed as is" 'grep -qxF "$body" "$mail"'
}

test_whitespace_only() {
  run_notify pass <<<$'  \n\t\n'

  check "whitespace-only exits 0" '[ $status -eq 0 ]'
  check "whitespace-only calls neither gate nor msmtp" '[ ! -e "$gate_calls" ] && [ ! -e "$mail" ]'
}

test_make_debug() {
  local input
  input=$(message "RES debug" "printed, not mailed")

  MAKE_DEBUG=1 run_notify pass <<<"$input"

  check "MAKE_DEBUG prints the input as is" '[ $status -eq 0 ] && [ "$out" = "$input" ]'
  check "MAKE_DEBUG calls neither gate nor msmtp" '[ ! -e "$gate_calls" ] && [ ! -e "$mail" ]'
}

test_msmtp_failure() {
  STUB_MSMTP_STATUS=1 run_notify pass <<<"$(message "RES lost" "the lost alert")"

  check "msmtp failure exits 1" '[ $status -eq 1 ]'
  check "msmtp failure reported on stderr, with the alert" \
    'grep -q "notify: msmtp failed" <<<"$err" && grep -qx "the lost alert" <<<"$err"'
}

test_gate_holds() {
  run_notify hold <<<"$(message "RES held")"

  check "held alert exits 75" '[ $status -eq 75 ]'
  check "held alert asks the gate on channel msmtp" '[ "$(cat "$gate_calls")" = "msmtp" ]'
  check "held alert never reaches msmtp" '[ ! -e "$mail" ]'
}

test_gate_output_is_mailed() {
  run_notify annotate <<<"$(message "RES noted" "the body")"

  check "the gate's output is what gets mailed" 'grep -qx "note from the gate" "$mail"'
}

# Runs notify with the named gate stub, leaving its exit status, stdout
# and stderr in status, out and err, and what the stubs saw in a fresh
# directory: args and mail from msmtp, gate_calls from the gate.
run_notify() {
  local gate=$1 calls
  calls=$(mktemp -d)

  args=$calls/args
  mail=$calls/mail
  gate_calls=$calls/gate_calls

  out=$(
    STUB_CALLS=$calls NOTIFY_MSMTP="$stubs/msmtp" NOTIFY_ALERT_GATE="$stubs/gate-$gate" \
      "$notify" 2>"$calls/stderr"
  )
  status=$?
  err=$(cat "$calls/stderr")
}

make_stubs() {
  stubs=$(mktemp -d)

  cat >"$stubs/msmtp" <<'EOF'
#!/bin/sh
echo "$@" >"$STUB_CALLS/args"
cat >"$STUB_CALLS/mail"
exit "${STUB_MSMTP_STATUS:-0}"
EOF

  cat >"$stubs/gate-pass" <<'EOF'
#!/bin/sh
echo "$@" >"$STUB_CALLS/gate_calls"
cat
EOF

  cat >"$stubs/gate-hold" <<'EOF'
#!/bin/sh
echo "$@" >"$STUB_CALLS/gate_calls"
cat >/dev/null
exit 75
EOF

  cat >"$stubs/gate-annotate" <<'EOF'
#!/bin/sh
cat
echo "note from the gate"
EOF

  chmod +x "$stubs"/*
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
