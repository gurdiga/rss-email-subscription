# smtp-out

Postfix and OpenDKIM for all of the app’s outbound mail. It publishes only `127.0.0.1:1587` (container port 587); the app reaches it on the Docker network as `smtp://smtp-out:587` (`SMTP_CONNECTION_STRING`).

The host’s ssmtp also relays through `localhost:1587`, for `watch-msmtp` only (see [host/README.md](../../host/README.md)). If the port changes, update `docker-compose.yml` and `host/etc/ssmtp/ssmtp.conf`.

Bind mounts: the queue at `.tmp/postfix-queue/`, so replacing the container keeps queued mail, and the DKIM keys at `.tmp/opendkim-keys/`, read-only.

delmon tracks deliveries by tailing this container’s log, which syslog-ng names after the container: renaming it means updating `SMTP_OUT_LOG` in `docker-compose.yml`.

## Rebuilding

A rebuild re-runs `apt-get upgrade`, so every unpinned package moves, mostly the TLS libraries. `postfix` and `opendkim` are pinned, and the keys and queue are bind mounts, so those stay put.

Do it just after the daily send, with the queue empty (`docker exec smtp-out postqueue -p`), for the longest watch before the next one.

1. `docker tag smtp-out:latest smtp-out:rollback-$(date -u +%F)`: the only safety net.
2. `make smtp-out start`.
3. Check that `postconf -n` matches its output from before, `docker logs smtp-out --since 5m` shows no opendkim errors, the canary below signs, and `postqueue -p` is empty.
4. Watch the next send: `"sent":N,"failed":0` in the sending report, then `status=sent` and `removed` per message. `deferred` or `bounced` above baseline means roll back.

Rollback: `docker tag smtp-out:rollback-YYYY-MM-DD smtp-out:latest && make start`. Seconds, no rebuild, queue intact.

### The DKIM canary

A signing failure degrades deliverability without erroring: `milter_default_action = tempfail` makes an unreachable milter loud, but not one that signs with the wrong key, or not at all.

OpenDKIM logs only via syslog, so the entrypoint runs GNU inetutils `syslogd` writing to stdout (`etc/syslog.conf`). Each message logs `DKIM-Signature field added (s=mail, d=feedsubscription.com)`, or why it went out unsigned, e.g. `no signing table match for '…'`:

```bash
swaks --server 127.0.0.1:1587 --from system@feedsubscription.com --to vlad@feedsubscription.com --h-Subject "DKIM canary"
docker logs --since 1m smtp-out 2>&1 | grep <QID>   # QID from "queued as <QID>"
```

The canary gets delivered: on an idle queue it’s gone before `postsuper -h` could hold it. Submitting on 1587 takes the app’s path (`smtpd_milters`); `docker exec smtp-out sendmail` would take `non_smtpd_milters` instead.

The log shows the message was signed, not that the key matches the published record. Check that without sending anything:

```bash
openssl rsa -in .tmp/opendkim-keys/feedsubscription.com.private -pubout
dig +short TXT mail._domainkey.feedsubscription.com
```

Or end to end: `dkim=pass header.d=feedsubscription.com` in the delivered canary’s `Authentication-Results`.

## What a CVE in this image can reach

Observed 2026-08-09, syslogd added 2026-12-18; re-check the linkage when the package set changes.

Nothing on the internet can connect to smtp-out. But it opens TLS to arbitrary MX servers, so a hostile MX can attack whatever handles that connection: OpenSSL and glibc, not GnuTLS.

```
postfix smtp   → libssl.so.3, libcrypto.so.3      (OpenSSL)
postfix tlsmgr → libssl.so.3, libcrypto.so.3      (OpenSSL)
libgnutls30    ← pulled in by libldap-2.5-0 and apt
opendkim       → libssl.so.3 AND libgnutls.so.30  (via libunbound)
syslogd        → libc only; listens on /dev/log, no network
```

GnuTLS is reachable only through LDAP lookups, which aren’t configured, or libunbound’s TLS, which opendkim never uses: it runs `Mode s` (sign-only) and resolves nothing. For the same reason, the perl and unbound CVEs with no upstream fix don’t matter: no perl process runs in the container, and no unbound daemon runs anywhere.
