#!/usr/bin/env bash

# Tests bin/reboot-report against stubs: needrestart prints a fixture,
# notify writes the mail to a file, and nothing is mailed.
#
# Needs GNU timeout, as prod has. On macOS that means coreutils’ gnubin
# ahead of /bin in PATH.

# The conditions are eval'd by check(): the single quotes are meant,
# and the variables only they read are not unused.
# shellcheck disable=SC2016,SC2034

set -uo pipefail

bin=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
script=$bin/reboot-report
failures=0

main() {
  test_kernel_and_services
  test_nothing_pending
  test_kernel_only
  test_services_only
  test_docker_service
  test_unknown_kernel_status
  test_needrestart_fails
  test_notify_fails

  echo
  if ((failures == 0)); then
    echo "ALL PASS"
  else
    echo "$failures FAILED"
    exit 1
  fi
}

test_kernel_and_services() {
  setup
  batch 3 ssh.service docker.service

  run_script
  check "exits 0" '[ $status -eq 0 ]'
  check "subject" 'grep -qx "Subject: RES reboot needed" "$mail"'
  check "kernel line" 'grep -qx "Kernel: running 5.15.0-203-generic, installed 5.15.0-204-generic" "$mail"'
  check "service count" 'grep -qx "Services on replaced libraries (2):" "$mail"'
  check "services sorted" '[ "$(grep -n "\.service$" "$mail" | cut -d: -f2 | tr -d " " | tr "\n" " ")" = "docker.service ssh.service " ]'
  check "upgrade before boot left out" '! grep -q "vim" "$mail"'
  check "arch suffix dropped" 'grep -qx "  libssl3 3.0.2-0ubuntu1.30 -> 3.0.2-0ubuntu1.31" "$mail"'
  check "two upgrades shown as one" 'grep -qx "  openssl 3.0.2-0ubuntu1.29 -> 3.0.2-0ubuntu1.31" "$mail"'
  check "fresh kernel install listed" 'grep -qx "  linux-image-5.15.0-204-generic <none> -> 5.15.0-204.214" "$mail"'
  check "gzipped log read" 'grep -q "^  rsyslog " "$mail"'
  check "status lines ignored" '[ "$(grep -c "^  libssl3 " "$mail")" -eq 1 ]'
  check "reboot command" 'grep -qx "  sudo reboot" "$mail"'
}

test_nothing_pending() {
  setup
  batch 1

  run_script
  check "nothing pending: exits 0" '[ $status -eq 0 ]'
  check "nothing pending: no mail" '[ ! -e "$mail" ]'
}

test_kernel_only() {
  setup
  batch 2

  run_script
  check "kernel only: mails" 'grep -q "^Kernel: running" "$mail"'
  check "kernel only: no services section" '! grep -q "^Services" "$mail"'
  check "kernel only: reboot subject" 'grep -qx "Subject: RES reboot needed" "$mail"'
}

test_services_only() {
  setup
  batch 1 packagekit.service cron.service

  run_script
  check "services only: no kernel line" '! grep -q "^Kernel" "$mail"'
  check "services only: lists the service" 'grep -qx "  cron.service" "$mail"'
  check "services only: restart subject" 'grep -qx "Subject: RES restart needed" "$mail"'
  check "services only: restart command" 'grep -qx "  sudo systemctl restart cron.service packagekit.service" "$mail"'
  check "services only: no reboot" '! grep -q "reboot" "$mail"'
}

test_docker_service() {
  setup
  batch 1 cron.service docker.service

  run_script
  check "docker service: reboot subject" 'grep -qx "Subject: RES reboot needed" "$mail"'
  check "docker service: reboot command" 'grep -qx "  sudo reboot" "$mail"'
  check "docker service: no restart command" '! grep -q "systemctl restart" "$mail"'
}

test_unknown_kernel_status() {
  setup
  batch 0

  run_script
  check "unknown kernel status: no mail" '[ ! -e "$mail" ]'
}

test_needrestart_fails() {
  setup
  printf '#!/bin/sh\necho "cannot read /proc" >&2\nexit 1\n' > "$dir/needrestart"

  run_script
  check "needrestart fails: exits 1" '[ $status -eq 1 ]'
  check "needrestart fails: BROKEN subject" 'grep -qx "Subject: RES reboot-report BROKEN" "$mail"'
  check "needrestart fails: carries its error" 'grep -q "cannot read /proc" "$mail"'
}

test_notify_fails() {
  setup
  batch 3
  printf '#!/bin/sh\ncat >/dev/null\nexit 1\n' > "$dir/notify"

  run_script
  check "notify fails: exits non-zero" '[ $status -ne 0 ]'
}

setup() {
  dir=$(mktemp -d)
  mail=$dir/mail

  printf '#!/bin/sh\ncat > "%s"\n' "$mail" > "$dir/notify"
  chmod +x "$dir/notify"

  cat > "$dir/dpkg.log" <<'EOF'
2026-11-01 06:10:00 upgrade vim:amd64 2:8.2.3995-1ubuntu2.20 2:8.2.3995-1ubuntu2.21
2026-11-10 06:50:00 upgrade openssl:amd64 3.0.2-0ubuntu1.29 3.0.2-0ubuntu1.30
2026-12-03 06:51:34 upgrade openssl:amd64 3.0.2-0ubuntu1.30 3.0.2-0ubuntu1.31
2026-12-03 06:52:07 upgrade libssl3:amd64 3.0.2-0ubuntu1.30 3.0.2-0ubuntu1.31
2026-12-03 06:52:09 status installed libssl3:amd64 3.0.2-0ubuntu1.31
2026-12-03 06:53:00 install linux-image-5.15.0-204-generic:amd64 <none> 5.15.0-204.214
EOF
  echo "2026-11-20 06:52:20 upgrade rsyslog:amd64 8.2112.0-2ubuntu2.6 8.2112.0-2ubuntu2.7" |
  gzip > "$dir/dpkg.log.2.gz"
}

# Writes a needrestart stub printing batch output: the kernel status
# first, then one line per service.
batch() {
  local ksta=$1
  shift

  {
    echo '#!/bin/sh'
    echo 'cat <<EOF'
    echo 'NEEDRESTART-VER: 3.5'
    echo 'NEEDRESTART-KCUR: 5.15.0-203-generic'
    echo 'NEEDRESTART-KEXP: 5.15.0-204-generic'
    echo "NEEDRESTART-KSTA: $ksta"
    for service in "$@"; do echo "NEEDRESTART-SVC: $service"; done
    echo 'EOF'
  } > "$dir/needrestart"
}

run_script() {
  chmod +x "$dir/needrestart" "$dir/notify"

  REBOOT_REPORT_NEEDRESTART=$dir/needrestart \
  REBOOT_REPORT_NOTIFY=$dir/notify \
  REBOOT_REPORT_DPKG_LOGS="$dir/dpkg.log*" \
  REBOOT_REPORT_BOOTED="2026-11-07 08:59:19" \
    "$script" >/dev/null 2>&1
  status=$?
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

main "$@"
