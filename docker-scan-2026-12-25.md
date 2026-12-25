# Docker scan 2026-12-25

Scanned on prod on 2026-12-25 after a reboot, so scout had nothing cached. Fixes were deployed afterwards and checked by package version inside the running images, not by a second scan: an uncached scan triggers DigitalOcean's memory alert.

| Image | Critical | High | Medium | Low | Status |
|-------|---------:|-----:|-------:|----:|--------|
| app | 1 | 38 | 23 | 1 | npm-internal, except `domutils` (deferred) |
| certbot | 0 | 11 | 24 | 3 | build-only or unused |
| logger | 0 | 1 | 2 | 0 | busybox fixed |
| smtp-in | 2 | 26 | 32 | 61 | `shadow` fixed; perl unfixed upstream |
| smtp-out | 3 | 31 | 61 | 76 | no fix upstream |
| postilion | 3 | 31 | 61 | 76 | no fix upstream |
| website | 0 | 9 | 11 | 1 | openssl fixed; busybox, libxslt, musl not yet in Alpine 3.24 |
| resolver | 0 | 3 | 95 | 4 | `shadow` and glibc fixed |

Counts are from the scan before the fixes.

## Fixed

| Image | Change | Verified in the running image |
|-------|--------|-------------------------------|
| website | Rebuilt | libssl3 3.5.10-r0 (5H) |
| resolver | Rebuilt | passwd 1:4.13+dfsg1-4ubuntu3.4, libc6 2.39-0ubuntu8.14 |
| logger | busybox pin 1.37.0-r34, since r31 had left Alpine 3.23 and the build failed (09fc8a6f) | busybox 1.37.0-r34, openssl 3.5.10-r0 |
| smtp-in | Rebuilt | passwd and login 1:4.13.1+dfsg1-0+deb12u1 |

## Follow-up: npm removed from app

`d6128100` deletes npm, corepack and Yarn from app's run stage; nothing there runs a package manager. Scout does not count files deleted in a later layer, so a rescan of app on prod went from 1C 38H to 0C 2H, leaving only `domutils`. Image size is unchanged because the files remain in the base layer.

A local scan, with Scout v1.28.0, also flagged `parse5` 7.3.0 (1H, CVE-2026-133245, fixed in 8.1.1), a direct dependency also used by `cheerio`. Prod's Scout v1.24.0 did not list it. Like `domutils`, its fix is a major version.

## Deferred, by decision

- app: `domutils` 3.2.2 (2H, CVE-2026-145165, CVE-2026-145164), a real dependency through `cheerio`, which parses feed HTML. The fix is `domutils` 4.1.0, but `cheerio` 1.2.0, the newest, still requires `^3.2.2`. Left until `cheerio` moves.

## ℹ️ No action

- app: the CRITICAL `cross-spawn` (CVE-2026-137199), `tar` (22H), `brace-expansion`, `http-cache-semantics`, `promzard`, `pacote`, `picomatch`, `ip-address` and `sigstore` are npm's own bundled modules under `/usr/local/lib/node_modules/npm/`.
- certbot: `sqlite`, `binutils`, `wheel`, `jaraco-context`.

## ℹ️ No fix available

| Image | Package | Findings |
|-------|---------|----------|
| smtp-in, smtp-out, postilion | perl 5.36.0-7+deb12u4 | 2C 1H (CVE-2026-151128, CVE-2026-151129), new |
| smtp-out, postilion | unbound 1.17.1-2+deb12u4 | 1C 6H (CVE-2026-81642) |
| smtp-in, smtp-out, postilion | krb5 1.20.1-2+deb12u5 | 10H |
| smtp-in, smtp-out, postilion | bind9, openssl, glibc, zlib | 6H, 4H, 3H, 1H |
| website | busybox 1.37.0-r35, libxslt 1.1.43-r4, musl 1.2.6-r3 | 2H, 1H, 1H; fixed versions not yet in Alpine 3.24 |

## Deploy

website, resolver and logger together, then smtp-in alone; a dry run before each `make start` confirmed only those were recreated. Site, `/track` and the API return 200, resolver answers DNS, logs flow, and smtp-in accepted outside connections after its restart. The smtp-in drain dropped two bounce notices to a domain refusing connections.

The scan took 12m20s and set off DigitalOcean's memory alert at 12:24 UTC (92.6%). Prod stayed up; the docker-scan skill now notes the alert as expected during an uncached scan.
