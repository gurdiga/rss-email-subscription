# postilion

Authenticated submission and DKIM signing for the personal domains, so Gmail can send as them. Named after the rider who carried the mail coach’s post. Design doc: [.tmp/POSTILION.md](../../.tmp/POSTILION.md), which is gitignored.

Inbound mail for these domains goes to smtp-in on port 25 (its `relay_domains` and `virtual`), not here.

## Policy

- Port 587 on the host, STARTTLS required, SASL PLAIN/LOGIN only after TLS. No port-25 listener.
- Only authenticated clients may relay.
- Recipient domains without DNS are refused at RCPT TO (`reject_unknown_recipient_domain`), so Gmail reports the typo itself instead of postilion bouncing it later as `MAILER-DAEMON@feedsubscription.com`.
- One login per domain, from `etc/postfix/sender_logins` (e.g. `gurdiga@gurdiga.com`), which also limits which MAIL FROM addresses each login may use (`reject_sender_login_mismatch`). Its password is in `POSTILION_SASL_PASSWORD_<DOMAIN>`: uppercased, dots and dashes become underscores.
- OpenDKIM signs with selector `mail`, one key per domain in `etc/opendkim/KeyTable`. It logs only via syslog, so the entrypoint runs GNU inetutils `syslogd` writing to stdout (`etc/syslog.conf`): each message logs `DKIM-Signature field added (s=mail, d=…)`, or why it went out unsigned, e.g. `no signing table match for '…'`.

## Volumes

- `.tmp/opendkim-keys` at `/mnt/opendkim-keys`, read-only: one `<domain>.private` per KeyTable domain, from `make dkim-key DKIM_DOMAIN=<domain>`. The container won’t start with one missing.
- The Let’s Encrypt cert at `/etc/postfix/cert/smtp.{cert,key}`, the same files as smtp-in. lego renews them in place, so the mounts stay current; the weekly `make restart-postilion` in cron makes sure Postfix loads the new ones.
- `.tmp/postilion-queue` at `/var/spool/postfix`.

## Gmail “Send mail as”

Server `feedsubscription.com` (the name on the cert, not the domain’s own), port 587, TLS. Username: the domain’s login from `sender_logins`; password: its `POSTILION_SASL_PASSWORD_<DOMAIN>` in prod `.env`.

## Mail from the droplet to the hosted domains

Mail from ssmtp, smtp-out or postilion to a hosted domain goes out through the public MX into smtp-in, like external mail. It used to bounce with “mail for &lt;domain&gt; loops back to myself”, because Postfix compares the remote server’s EHLO name with its own `myhostname`, and every container used `feedsubscription.com`. smtp-in now uses `mx.feedsubscription.com`, with `smtp_helo_name = feedsubscription.com` so outbound HELO and SPF are unchanged. Don’t “simplify” it back.

## Adding a domain

Config only, no code:

1. `make dkim-key DKIM_DOMAIN=example.com`: on prod for the real key, locally for a throwaway. The DNS record lands in `.tmp/opendkim-keys/example.com.txt`.
2. postilion: `etc/postfix/sender_logins` (`@example.com vlad@example.com`), `etc/opendkim/KeyTable` and `etc/opendkim/SigningTable`.
3. Password: `POSTILION_SASL_PASSWORD_EXAMPLE_COM` in prod `.env`, `.env.sample`, and postilion’s environment in `docker-compose.yml`. Add it to prod `.env` before `git pull` there, or every `docker compose` call fails (`${…?}`). Make it shell-safe (`openssl rand -hex 24`): Makefile targets `source .env` in bash, so an `&` or `;` splits the line, and the error prints part of the password.
4. smtp-in: `relay_domains` in `etc/postfix/main.cf.override`, and a `virtual` line.
5. On prod, `make smtp-in postilion start`, once step 1’s key exists there.
6. `dns/example.com.txt` (pattern: `dns/gurdiga.com.txt`), then publish it as below. Only after step 5: until smtp-in accepts the domain, mail to the new MX bounces.

## Publishing DNS on Cloudflare

The personal domains’ DNS is on Cloudflare, which `dns/update.sh` (DigitalOcean-only) doesn’t cover. The `cf` CLI does, after `cf auth login`:

```bash
cf dns records create -z example.com --body '{"type":"A","name":"mx.example.com","content":"207.154.253.211","ttl":3600,"proxied":false}'
cf dns records create -z example.com --body '{"type":"MX","name":"example.com","content":"mx.example.com","priority":10,"ttl":3600}'
cf dns records create -z example.com --body '{"type":"TXT","name":"example.com","content":"\"v=spf1 a:mx.example.com ~all\"","ttl":3600}'
cf dns records create -z example.com --body '{"type":"TXT","name":"_dmarc.example.com","content":"\"v=DMARC1; p=none; rua=mailto:dmarc-reports@example.com; ri=604800\"","ttl":3600}'
cf dns records create -z example.com --body '{"type":"TXT","name":"mail._domainkey.example.com","content":"\"v=DKIM1; h=sha256; k=rsa; p=…\"","ttl":3600}'
```

- The A record must be DNS-only (`"proxied":false`): proxying breaks SMTP and points SPF at Cloudflare’s edge.
- TXT content carries its own double quotes.
- `opendkim-genkey` splits the key in `.tmp/opendkim-keys/example.com.txt` into quoted chunks: join them into one `p=` string.
- Email Routing must stay off (`cf email-routing settings get -z example.com`): turning it on replaces the MX records.
- `--dry-run` only builds the request; it proves nothing about permissions.

Check against the zone’s own nameserver, where TXT records take ~20 s to show, then send a test through the whole path:

```bash
dig @1.1.1.1 +short NS example.com                 # e.g. duke.ns.cloudflare.com
dig @duke.ns.cloudflare.com +short MX example.com
docker exec postilion opendkim-testkey -d example.com -s mail -vvv   # "key OK"; "not secure" only means no DNSSEC

# On prod: smtp-out looks up the new MX and hands the message to smtp-in, which forwards it to Gmail.
printf 'Subject: example.com inbound test\n\ntest\n' |
  docker exec -i smtp-out sendmail -f test@feedsubscription.com someone@example.com
docker logs --since 1m smtp-in 2>&1 | grep status=   # status=sent to gurdiga@gmail.com
```
