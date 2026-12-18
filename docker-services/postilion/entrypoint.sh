#!/usr/bin/env bash
set -euo pipefail

log() { printf '[postilion] %s\n' "$*" >&2; }
fail() { log "ERROR: $*"; exit 1; }

apply_postfix_overrides() {
  local override="/etc/postfix/main.cf.override"
  [ -f "$override" ] || fail "Postfix override file missing at ${override}"

  while IFS= read -r line; do
    [ -n "$line" ] || continue
    case "$line" in \#*) continue;; esac
    postconf -e "$line"
  done <"$override"
}

configure_master() {
  # Submission-only service: authenticated clients on 587; no port-25
  # listener (inbound MX traffic is smtp-in’s job).
  postconf -M# smtp/inet
  postconf -M "submission/inet=submission inet n - y - - smtpd"
}

# One SASL login per domain, derived from the sender_logins map, so that
# adding a domain is a config-only change. Each login user@domain requires
# its own password in POSTILION_SASL_PASSWORD_<DOMAIN> (dots/dashes
# become underscores, uppercased).
configure_sasl() {
  local logins login user domain var password
  logins=$(grep -Ev '^\s*(#|$)' /etc/postfix/sender_logins | awk '{print $2}' | sort -u)
  [ -n "$logins" ] || fail "No logins found in /etc/postfix/sender_logins"

  while read -r login; do
    user="${login%%@*}"
    domain="${login##*@}"
    var="POSTILION_SASL_PASSWORD_$(echo "$domain" | tr '[:lower:].-' '[:upper:]__')"
    password="${!var:-}"
    [ -n "$password" ] || fail "${var} is required (password for SASL login ${login})"
    echo "$password" | saslpasswd2 -p -c -u "$domain" "$user"
    log "SASL login created: ${login}"
  done <<<"$logins"

  usermod -a -G sasl postfix
  chown root:sasl /etc/sasldb2
  chmod 640 /etc/sasldb2
  cp -f /etc/sasldb2 /var/spool/postfix/etc/sasldb2
  chown root:sasl /var/spool/postfix/etc/sasldb2
  chmod 640 /var/spool/postfix/etc/sasldb2

  postconf -e \
    'smtpd_sasl_auth_enable=yes' \
    'smtpd_sasl_security_options=noanonymous' \
    'smtpd_sasl_local_domain=' \
    'broken_sasl_auth_clients=yes' \
    'smtpd_sasl_type=cyrus' \
    'smtpd_sasl_path=smtpd'
}

configure_tls() {
  local cert="/etc/postfix/cert/smtp.cert"
  local key="/etc/postfix/cert/smtp.key"
  if [ -f "$cert" ] && [ -f "$key" ]; then
    postconf -e \
      "smtpd_tls_cert_file=${cert}" \
      "smtpd_tls_key_file=${key}" \
      'smtpd_use_tls=yes'
  else
    fail "TLS cert/key not found at ${cert} / ${key}"
  fi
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
  local key_table="/etc/opendkim/KeyTable"
  local dest_dir="/etc/opendkim/keys"

  mkdir -p "$dest_dir"

  # Install a key for every domain listed in KeyTable, so that adding a
  # domain is a config-only change. KeyTable line format:
  #   mail._domainkey.example.com example.com:mail:/etc/opendkim/keys/example.com.private
  local spec domain key
  while read -r _ spec; do
    [ -n "$spec" ] || continue
    domain="${spec%%:*}"
    key="${spec##*:}"
    [ -f "${source_dir}/${domain}.private" ] || fail "DKIM key not found at ${source_dir}/${domain}.private"
    log "Installing DKIM key for ${domain}"
    cp "${source_dir}/${domain}.private" "$key"
    chown opendkim:opendkim "$key"
    chmod 600 "$key"
  done < <(grep -Ev '^\s*(#|$)' "$key_table")

  log "Starting opendkim"
  opendkim -x /etc/opendkim/opendkim.conf
  wait_for_milter || fail "opendkim did not bind 127.0.0.1:8891"

  # tempfail, not accept: when the milter is unreachable, hold the mail
  # instead of delivering it unsigned. sandradodd.com is DMARC p=reject
  # with strict alignment, and the clients here are interactive
  # submitters, so a 451 surfaces to whoever sent it, where accept would
  # spend the message unsigned and say nothing.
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
  apply_postfix_overrides
  configure_master

  install -d /var/spool/postfix/etc/postfix/sasl
  cp -f /etc/resolv.conf /var/spool/postfix/etc/resolv.conf
  cp -f /etc/hosts /var/spool/postfix/etc/hosts
  cp -f /etc/nsswitch.conf /var/spool/postfix/etc/nsswitch.conf
  # Chrooted smtpd reads the SASL config from inside the chroot; without
  # this copy mech_list is ignored and all mechanisms get advertised.
  cp -f /etc/postfix/sasl/smtpd.conf /var/spool/postfix/etc/postfix/sasl/smtpd.conf

  configure_sasl
  configure_tls
  start_syslogd
  configure_opendkim

  supervise_milter &

  log "Starting postfix in foreground"
  exec postfix start-fg
}

main "$@"
