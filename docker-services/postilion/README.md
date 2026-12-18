# postilion

Authenticated mail submission + DKIM signing for personal domains (first: gurdiga.com). Named after the rider who carried the mail coach’s post. Design doc: [POSTILION.md](../../POSTILION.md).

Inbound mail for these domains is NOT handled here — it arrives at smtp-in on port 25 (the domains are listed in smtp-in’s `relay_domains` and `virtual`).

## Ports

- Host `587` → container `587`: public submission (STARTTLS required, SASL PLAIN/LOGIN after TLS only). The container’s port-25 listener is disabled in `entrypoint.sh`.

## Policy

- Only SASL-authenticated clients may relay: `smtpd_relay_restrictions = permit_sasl_authenticated, reject`.
- One login per domain, derived from `etc/postfix/sender_logins` (e.g. `gurdiga@gurdiga.com` for gurdiga.com). Each login’s password comes from its own required env var `POSTILION_SASL_PASSWORD_<DOMAIN>` (dots/dashes → underscores, uppercased: `POSTILION_SASL_PASSWORD_GURDIGA_COM`). `sender_logins` also restricts which MAIL FROM addresses each login may use (`reject_sender_login_mismatch`).
- Outgoing mail is DKIM-signed by OpenDKIM (selector `mail`, keys per domain in `etc/opendkim/KeyTable`). OpenDKIM can only log via syslog, so the entrypoint runs GNU inetutils `syslogd` writing to stdout (`etc/syslog.conf`): each message logs `DKIM-Signature field added (s=mail, d=…)` or, when it goes out unsigned, the reason, e.g. `no signing table match for '…'`.
- `etc/postfix/virtual` short-circuits mail addressed *to* the personal domains (e.g. Gmail’s send-as verification email) straight to gurdiga@gmail.com.

## Volumes

- `./.tmp/opendkim-keys:/mnt/opendkim-keys:ro` — private DKIM keys, one `<domain>.private` per domain in KeyTable. Generate with `make dkim-key DKIM_DOMAIN=<domain>`. The container fails to start if any is missing.
- Let’s Encrypt cert mounted as `/etc/postfix/cert/smtp.{cert,key}` (same files as smtp-in). Because these are bind-mounted files, renewal leaves the container holding stale inodes — hence the weekly `make restart-postilion` cron.
- `./.tmp/postilion-queue:/var/spool/postfix` — postfix queue persists across restarts.

## Mail client settings (Gmail “send mail as”)

- SMTP server: `feedsubscription.com` (matches the TLS cert; do NOT use the domain’s own name), port `587`, TLS.
- Username: the domain’s login from `sender_logins` (e.g. `gurdiga@gurdiga.com`); password: the domain’s `POSTILION_SASL_PASSWORD_<DOMAIN>` from prod `.env`.

## Droplet-origin mail to the hosted domains

Mail originated on the droplet itself (ssmtp/smtp-out) addressed to a personal domain used to bounce with “mail for &lt;domain&gt; loops back to myself”: smtp-out’s loop detection compares the EHLO reply hostname of the server it connects to against its own `myhostname`, and both containers used `feedsubscription.com`. Fixed by setting smtp-in’s `myhostname = mx.feedsubscription.com` (with `smtp_helo_name` pinned to `feedsubscription.com` so outbound HELO/SPF is unchanged) — droplet-origin mail now relays through smtp-in like any external mail. Don’t “simplify” smtp-in’s hostname back to feedsubscription.com.

## Adding a domain (config-only; no code changes)

1. `make dkim-key DKIM_DOMAIN=example.com` — on prod for the real key, locally for a throwaway. Publishable DNS record lands in `.tmp/opendkim-keys/example.com.txt`.
2. postilion config lines: `etc/postfix/main.cf.override` (append to `virtual_alias_domains`), `etc/postfix/virtual` (`@example.com gurdiga@gmail.com`), `etc/postfix/sender_logins` (`@example.com gurdiga@example.com` — its own login), `etc/opendkim/KeyTable` + `etc/opendkim/SigningTable` (selector `mail`).
3. New password: `POSTILION_SASL_PASSWORD_EXAMPLE_COM` in prod `.env` (+ `.env.sample`) and in the `postilion` service environment in `docker-compose.yml`. Put it in prod `.env` *before* `git pull` there: the compose file requires it (`${…?}`), so every `docker compose` call fails without it. Keep it shell-safe (`openssl rand -hex 24`): Makefile targets `source .env` in bash, so an `&` or `;` splits the line and the error message prints part of the password.
4. smtp-in: append to `relay_domains` in `etc/postfix/main.cf.override` + add the `virtual` line.
5. Rebuild + restart postilion and smtp-in: `make smtp-in postilion start` on prod, after step 1’s key exists there (the entrypoint refuses to start without it).
6. New `dns/example.com.txt` (see `dns/gurdiga.com.txt` for the pattern); publish its records. Do this after step 5, or mail sent to the new MX bounces until smtp-in accepts the domain.

## Publishing DNS records on Cloudflare

The personal domains’ DNS is on Cloudflare, which `dns/update.sh` (DigitalOcean-only) doesn’t manage. The `cf` CLI does, once `cf auth login` has run:

```bash
cf dns records create -z example.com --body '{"type":"A","name":"mx.example.com","content":"207.154.253.211","ttl":3600,"proxied":false}'
cf dns records create -z example.com --body '{"type":"MX","name":"example.com","content":"mx.example.com","priority":10,"ttl":3600}'
cf dns records create -z example.com --body '{"type":"TXT","name":"example.com","content":"\"v=spf1 a:mx.example.com ~all\"","ttl":3600}'
cf dns records create -z example.com --body '{"type":"TXT","name":"_dmarc.example.com","content":"\"v=DMARC1; p=none; rua=mailto:dmarc-reports@example.com; ri=604800\"","ttl":3600}'
cf dns records create -z example.com --body '{"type":"TXT","name":"mail._domainkey.example.com","content":"\"v=DKIM1; h=sha256; k=rsa; p=…\"","ttl":3600}'
```

- `proxied: false` on the A record: a proxied (orange-cloud) record breaks SMTP and makes SPF resolve to Cloudflare’s edge.
- TXT content carries its own double quotes inside the JSON string.
- The DKIM `p=` value comes from `.tmp/opendkim-keys/example.com.txt`, which `opendkim-genkey` splits into several quoted chunks: join them into one string.
- Cloudflare Email Routing must stay off (`cf email-routing settings get -z example.com` shows `"enabled": false`): turning it on replaces the MX records with its own.
- `--dry-run` only builds the request; it doesn’t check permissions.

Verify against the zone’s own nameserver rather than a caching resolver (TXT records take ~20 s to appear there), then send a test message through the whole path:

```bash
dig @1.1.1.1 +short NS example.com   # e.g. duke.ns.cloudflare.com
dig @duke.ns.cloudflare.com +short MX example.com
docker exec postilion opendkim-testkey -d example.com -s mail -vvv   # "key OK"; "not secure" only means no DNSSEC

# On prod: smtp-out looks up the new MX and hands it to smtp-in, which forwards to Gmail.
printf 'Subject: example.com inbound test\n\ntest\n' |
  docker exec -i smtp-out sendmail -f test@feedsubscription.com someone@example.com
docker logs --since 1m smtp-in 2>&1 | grep status=   # status=sent to gurdiga@gmail.com
```
