#!/usr/bin/env bash
set -euo pipefail

log() { printf '[smtp-out] %s\n' "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

DOMAIN="${POSTFIX_myhostname:-feedsubscription.com}"

apply_postfix_config() {
  log "Applying Postfix configuration"

  postconf -e \
    "myhostname=feedsubscription.com" \
    "mydestination=localhost" \
    "maillog_file=/dev/stdout" \
    "smtp_address_preference=ipv4" \
    "mynetworks=127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16" \
    "notify_classes=bounce,resource,software" \
    "message_size_limit=10485760" \
    "virtual_alias_domains=feedsubscription.com" \
    "virtual_alias_maps=texthash:/etc/postfix/virtual" \
    "transport_maps=texthash:/etc/postfix/transport" \
    "smtpd_tls_security_level=none" \
    "smtp_tls_security_level=may" \
    "ms-throttle_destination_concurrency_limit=1" \
    "ms-throttle_destination_rate_delay=5s" \
    "ms-throttle_destination_concurrency_failed_cohort_limit=10" \
    "yahoo-throttle_destination_concurrency_limit=1" \
    "yahoo-throttle_destination_rate_delay=5s" \
    "yahoo-throttle_destination_concurrency_failed_cohort_limit=10" \
    "comcast-throttle_destination_concurrency_limit=1" \
    "comcast-throttle_destination_rate_delay=15s" \
    "comcast-throttle_destination_concurrency_failed_cohort_limit=10"
}

# opendkim can only log through syslog, and the container has no /dev/log
# otherwise, so without this its errors and signing decisions are dropped.
# Postfix doesn’t need it: postlogd writes maillog_file itself. The loop
# restarts syslogd rather than taking postfix down, because losing the
# log costs nothing in delivery; `|| status=$?` keeps set -e from ending
# the loop on the first nonzero exit.
start_syslogd() {
  log "Starting syslogd"
  while true; do
    local status=0
    syslogd --no-detach --no-klog --no-forward --mark=0 || status=$?
    log "syslogd exited with status ${status}, restarting"
    sleep 1
  done &

  for _ in $(seq 1 50); do
    if [ -S /dev/log ]; then
      return 0
    fi

    sleep 0.1
  done

  fail "syslogd did not create /dev/log"
}

configure_opendkim() {
  local source_dir="/mnt/opendkim-keys"
  local dest_dir="/etc/opendkim/keys"
  local key="${dest_dir}/${DOMAIN}.private"

  [ -f "${source_dir}/${DOMAIN}.private" ] || fail "DKIM key not found at ${source_dir}/${DOMAIN}.private"

  mkdir -p "${dest_dir}"
  log "Copying DKIM keys from ${source_dir} to ${dest_dir}"
  cp "${source_dir}/${DOMAIN}.private" "${dest_dir}/"

  chown opendkim:opendkim "$key"
  chmod 600 "$key"

  log "Starting opendkim"
  opendkim -x /etc/opendkim/opendkim.conf
  wait_for_milter || fail "opendkim did not bind 127.0.0.1:8891"

  # tempfail, not accept: when the milter is unreachable, hold the mail
  # instead of delivering it unsigned. DMARC is p=reject with strict
  # alignment, so unsigned mail only survives where SPF also aligns,
  # which it doesn’t through a forwarder. The app leaves failed messages
  # in the outbox and retries hourly, so deferring costs a delay.
  postconf -e \
    'milter_default_action=tempfail' \
    'milter_protocol=6' \
    'smtpd_milters=inet:127.0.0.1:8891' \
    'non_smtpd_milters=inet:127.0.0.1:8891'
}

# opendkim daemonizes before it binds, and the parent exits 0 whether or
# not the child gets there, so a socket it can’t bind used to leave
# postfix running with nothing on 8891.
wait_for_milter() {
  for _ in $(seq 1 50); do
    if milter_is_listening; then
      return 0
    fi

    sleep 0.1
  done

  return 1
}

milter_is_listening() {
  netstat -lnt | grep -q '127\.0\.0\.1:8891'
}

# Postfix becomes PID 1 below, so opendkim dying afterwards leaves the
# container up and every message tempfailing until a human looks. Take
# postfix down instead and let restart: always bring the pair back.
supervise_milter() {
  while sleep 30; do
    if ! milter_is_listening; then
      log "opendkim is gone, stopping postfix to force a restart"
      kill 1
      return
    fi
  done
}

main() {
  # Add app hostname mapping for better log readability
  # NOTE: This only affects /etc/hosts lookups, not PTR reverse DNS
  echo "10.5.5.100 app" >> /etc/hosts

  # Copy system files needed by postfix chroot
  mkdir -p /var/spool/postfix/etc
  cp -f /etc/resolv.conf /var/spool/postfix/etc/resolv.conf
  cp -f /etc/hosts /var/spool/postfix/etc/hosts
  cp -f /etc/nsswitch.conf /var/spool/postfix/etc/nsswitch.conf

  apply_postfix_config
  start_syslogd
  configure_opendkim

  supervise_milter &

  log "Starting postfix in foreground"
  exec postfix start-fg
}

main "$@"
