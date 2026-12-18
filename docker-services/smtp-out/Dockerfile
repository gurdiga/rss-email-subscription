FROM debian:bookworm-slim@sha256:abd67ffcfa541b485a3dff59865ab629aa048a6c613e639d36e7456b0b229241

ENV DEBIAN_FRONTEND=noninteractive

# Retries let an on-path attacker slip in an unsigned .deb (CVE-2026-109518),
# and the pinned base image may predate the fix.
RUN echo 'Acquire::Retries "0";' > /etc/apt/apt.conf.d/99no-retries \
 && apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends \
    # Core mail services
    'postfix=3.7.11-0+deb12u1' \
    'opendkim=2.11.0~beta2-8+deb12u1' \
    'ca-certificates=20250419~deb12u2' \
    # Utilities
    'bind9-dnsutils=1:9.18.49-1~deb12u3' \
    'procps=2:4.0.2-3' \
    'net-tools=2.10-0.1+deb12u2' \
    'inetutils-syslogd=2:2.4-2+deb12u3' \
 && rm -rf /var/lib/apt/lists/*

# Create required directories
RUN mkdir -p \
    /etc/opendkim \
    /var/run/opendkim

# Copy configuration files
COPY etc/postfix/virtual /etc/postfix/virtual
COPY etc/postfix/transport /etc/postfix/transport
COPY etc/postfix/master.cf /etc/postfix/master.cf
COPY etc/opendkim/opendkim.conf /etc/opendkim/opendkim.conf
COPY etc/opendkim/KeyTable /etc/opendkim/KeyTable
COPY etc/opendkim/SigningTable /etc/opendkim/SigningTable
COPY etc/opendkim/TrustedHosts /etc/opendkim/TrustedHosts
COPY etc/syslog.conf /etc/syslog.conf
COPY entrypoint.sh /usr/local/bin/entrypoint.sh

# TODO(debian-upgrade): postmap uses BerkeleyDB, deprecated in Postfix 3.11+.
# Migrate to LMDB or CDB when upgrading the base image.
# Also review delmon log regexes (src/app/delivery-monitoring/line-processing.ts)
# — Postfix 3.11+ adds TLS security level fields to delivery log lines.
# Generate postfix lookup tables
RUN postmap /etc/postfix/virtual \
 && postmap /etc/postfix/transport

# Make entrypoint executable
RUN chmod +x /usr/local/bin/entrypoint.sh

ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
