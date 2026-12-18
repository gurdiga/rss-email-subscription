FROM debian:bookworm-slim@sha256:abd67ffcfa541b485a3dff59865ab629aa048a6c613e639d36e7456b0b229241

ENV DEBIAN_FRONTEND=noninteractive

# Retries let an on-path attacker slip in an unsigned .deb (CVE-2026-109518),
# and the pinned base image may predate the fix.
RUN echo 'Acquire::Retries "0";' > /etc/apt/apt.conf.d/99no-retries \
 && apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends \
    'postfix=3.7.11-0+deb12u1' \
    'opendkim=2.11.0~beta2-8+deb12u1' \
    'opendkim-tools=2.11.0~beta2-8+deb12u1' \
    'sasl2-bin=2.1.28+dfsg-10+deb12u1' \
    'libsasl2-modules=2.1.28+dfsg-10+deb12u1' \
    'bind9-dnsutils=1:9.18.49-1~deb12u3' \
    'ca-certificates=20250419~deb12u2' \
    'procps=2:4.0.2-3' \
    'net-tools=2.10-0.1+deb12u2' \
    'inetutils-syslogd=2:2.4-2+deb12u3' \
 && rm -rf /var/lib/apt/lists/*

RUN mkdir -p \
    /etc/postfix/sasl \
    /etc/opendkim \
    /var/run/opendkim

# NOTE: All postfix lookup tables are texthash: — no postmap/BerkeleyDB.
COPY etc/postfix/sasl/smtpd.conf /etc/postfix/sasl/smtpd.conf
COPY etc/postfix/virtual /etc/postfix/virtual
COPY etc/postfix/sender_logins /etc/postfix/sender_logins
COPY etc/postfix/main.cf.override /etc/postfix/main.cf.override
COPY etc/opendkim/opendkim.conf /etc/opendkim/opendkim.conf
COPY etc/opendkim/KeyTable /etc/opendkim/KeyTable
COPY etc/opendkim/SigningTable /etc/opendkim/SigningTable
COPY etc/opendkim/TrustedHosts /etc/opendkim/TrustedHosts
COPY etc/syslog.conf /etc/syslog.conf
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
