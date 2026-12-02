FROM alpine:3.23.4@sha256:5b10f432ef3da1b8d4c7eb6c487f2f5a8f096bc91145e68878dd4a5019afde11

VOLUME /var/log/syslog-ng
EXPOSE 514/udp 601/tcp 6514/tcp

RUN apk update --no-cache && apk upgrade --no-cache

# curl is deliberately absent: nothing here invokes it, and syslog-ng needs only
# libcurl (for its http() destination), which apk pulls in as a dependency.
#
# This does NOT reduce the CVE count, so don't "fix" it by reinstalling curl and
# pinning: Scout attributes libcurl's vulnerabilities to the curl source
# package, so the findings follow libcurl's version, not the binary's presence.
# They were unfixed upstream until 8.22.0-r0; no pin is needed because apk
# resolves libcurl to the newest version at build time. Omitting the binary only
# trims attack surface. website:latest can reach zero here because nginx needs
# no libcurl.
RUN apk add --no-cache \
  busybox=1.37.0-r31 \
  openssl=3.5.10-r0 \
  c-ares=1.34.9-r0 \
  tini=0.19.0-r3 \
  syslog-ng=4.10.2-r2 \
  logrotate=3.22.0-r0

COPY syslog-ng.conf /etc/syslog-ng/syslog-ng.conf
COPY logrotate.conf /etc/logrotate.d/feedsubscription.conf
COPY start.sh /start.sh

ENTRYPOINT [ "tini", "--" ]

CMD [ "/start.sh" ]
