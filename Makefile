# .ONESHELL only works for GNU Make 3.82+
.ONESHELL:

SHELL = bash
TIME=gtime -f '%es'
DOCKER_BUILD_FLAGS ?=
NOTIFY := $(CURDIR)/bin/notify
ALERT_GATE := $(CURDIR)/bin/alert-gate

# -f keeps the gitignored docker-compose.override.yml out: compose merges it
# by default, and these targets want the image names as committed. The two
# --no flags let compose read the file without the required variables from
# .env, which matter to none of the targets that only look up image names.
COMPOSE_CONFIG := docker compose -f docker-compose.yml config --no-interpolate --no-consistency

RED='\e[0;31m'
NC='\033[0m' # No Color
ERROR="${RED}ERROR${NC}"
YELLOW='\e[38;5;82m'
DEBUG="${YELLOW}DEBUG${NC}"

default: pre-commit

local-test:
	@require=$${DATA_DIR_ROOT:?envar is missing}
	feed_id=$${FEED_ID:-testblog}

	# This is necessary when sending through prod smtp-in
	export DOMAIN_NAME=feedsubscription.com

	rm -v $$DATA_DIR_ROOT/accounts/da772874f7963b4612ec6c59005c7fbe1b0264302a501568cfed1e5035080ef5/feeds/$${feed_id}/lastPostMetadata.json
	node_modules/.bin/ts-node src/app/cron-cli.ts rss-checking $${feed_id}
	node_modules/.bin/ts-node src/app/cron-cli.ts email-sending $${feed_id}

email-sending:
	node_modules/.bin/ts-node src/app/cron-cli.ts email-sending testblog

rss-checking:
	@require=$${DATA_DIR_ROOT:?envar is missing}
	rm -v $$DATA_DIR_ROOT/accounts/da772874f7963b4612ec6c59005c7fbe1b0264302a501568cfed1e5035080ef5/feeds/{gurdiga,testblog,blogger}/lastPostMetadata.json

	node_modules/.bin/ts-node src/app/cron-cli.ts rss-checking testblog
	node_modules/.bin/ts-node src/app/cron-cli.ts rss-checking gurdiga
	node_modules/.bin/ts-node src/app/cron-cli.ts rss-checking blogger

test:
	@export TS_NODE_TRANSPILE_ONLY=true LOG_LEVEL=silent
	node_modules/.bin/mocha \
		--require ts-node/register \
		--reporter dot \
		'src/**/*.spec.ts'

test-quiet:
	@printf "Test... "
	$(TIME) $(MAKE) test > /dev/null

t: test

# Without BASH_ENV: where rvm sets it, rvm dies under the specs’ set -u
# before their first line. On macOS alert-gate.spec needs tools of
# prod’s: see its header.
test-shell-scripts:
	@git ls-files -z 'bin/*.spec' | xargs -0 -n1 env -u BASH_ENV

test-shell-scripts-quiet:
	@printf "Test shell scripts... "
	$(TIME) $(MAKE) test-shell-scripts > /dev/null

tsh: test-shell-scripts

tw:
	@export TS_NODE_TRANSPILE_ONLY=true
	node_modules/.bin/mocha \
		--require ts-node/register \
		--reporter dot \
		--watch \
		--watch-files src \
		'src/**/*.spec.ts'

edit:
	code -n .

e: edit

compile:
	node_modules/.bin/tsc --project tsconfig.json && \
	node_modules/.bin/tsc --project src/web-ui/tsconfig.json

compile-quiet:
	@printf "Compile... "
	$(TIME) $(MAKE) compile web-ui check-no-node-in-web-ui > /dev/null

check-no-node-in-web-ui:
	@set +o pipefail
	grep --line-number --color=always -RF 'node:' dist/api/web-ui-scripts/ |
	tee /dev/stderr | ifne false

c: compile
cw:
	node_modules/.bin/tsc --watch --project tsconfig.json &
	node_modules/.bin/tsc --watch --project src/web-ui/tsconfig.json

pre-commit: lint-quiet compile-quiet test-quiet test-shell-scripts-quiet format-check-quiet
pc: pre-commit

lint: lint-mocha-only lint-require-strict-interpolation lint-comment-width lint-docker-compose lint-dockerfile lint-shell-scripts lint-nginx-config lint-dnsmasq-conf lint-cron-d
l: lint

unused-exports:
	npx ts-prune | grep -v '(used in module)'

lint-quiet:
	@printf "Lint... "
	$(TIME) $(MAKE) lint > /dev/null

# docker cp website:/etc/nginx/nginx.conf website/nginx/ # plus, comment out irrelevant pieces
lint-nginx-config:
	@if git diff --cached --name-only | grep -q '^website/nginx/'; then \
		nginx_image=`$(COMPOSE_CONFIG) --format json | jq -r .services.website.image`; \
		docker run --rm \
			-v $$PWD/website/nginx/nginx.conf:/etc/nginx/nginx.conf:ro \
			-v $$PWD/website/nginx/conf.d/website.conf:/etc/nginx/conf.d/website.conf:ro \
			-v $$PWD/.tmp/certbot/conf/live/feedsubscription.com/fullchain.pem:/etc/letsencrypt/live/feedsubscription.com/fullchain.pem:ro \
			-v $$PWD/.tmp/certbot/conf/live/feedsubscription.com/privkey.pem:/etc/letsencrypt/live/feedsubscription.com/privkey.pem:ro \
			-e NGINX_ENTRYPOINT_QUIET_LOGS=1 \
			"$$nginx_image" \
			nginx -q -t -c /etc/nginx/nginx.conf; \
	fi

lint-docker-compose:
	docker compose --file docker-compose.yml config

lint-dnsmasq-conf:
	@command="dnsmasq --test -C docker-services/resolver/etc/dnsmasq.conf"
	if ! $$command &> /dev/null; then
		$$command
	fi

# Only when relevant files are staged: it needs Docker running.
lint-cron-d:
	@if git diff --cached --name-only | grep -qE '^(host/etc/cron\.d/|bin/lint-cron-d$$)'; then
		bin/lint-cron-d
	fi

lint-dockerfile:
	find docker-services -name Dockerfile |
	# tee /dev/stderr | # DEBUG
	xargs hadolint

# From the index rather than from find: the scripts in bin/ have no
# extension, and a find wide enough to catch them also caught the .sh
# files git leaves under .git during a rebase and a vendored
# playwright-core under .tmp — neither ours to lint.
lint-shell-scripts:
	@git ls-files -z \
		'*.sh' \
		'bin/*' \
		':!bin/delivery-report' `# delivery-report is awk` \
	|	xargs -0 shellcheck

lsh: lint-shell-scripts

lint-mocha-only:
	@# BASH_ENV sources ~/.bash_profile which sets pipefail; on macOS,
	# xargs exits 123 when grep finds no match, and pipefail would propagate that
	set +o pipefail
	function changed_files {
		# List staged files if any, or changed if not
		git diff-index --cached --name-only HEAD | ifne -n \
		git diff-index --name-only HEAD |
		while read file; do if [ -f "$$file" ]; then echo "$$file"; fi; done
	}

	changed_files | grep -E '.spec.ts$$' | xargs grep --color=always -H --line-number -F ".only" | tee /dev/stderr | ifne false

lint-require-strict-interpolation:
	@set +o pipefail
	find src -name '*.ts' |
	grep -v src/web-ui/subscription-form.ts | # exceptions
	xargs grep --color=always --line-number -P '(?<!si)`[^;\]), ]' |
	awk '!/type [A-Z]/' |
	tee /dev/stderr | ifne false

# Prettier never reflows comments, so this holds them to 72 columns.
# Added lines only: hundreds of older comments are longer, and they get
# rewrapped as their files are edited. Perl rather than awk, to count
# characters rather than bytes; lines with a URL are exempt.
lint-comment-width:
	@if git diff --cached --quiet -- '*.ts'; then diff_args=HEAD; else diff_args=--cached; fi
	git diff $$diff_args -U0 --no-color -- '*.ts' |
	perl -CSD -ne '
		if (m{^\+\+\+ b/(.*)}) { $$file = $$1; next }
		if (/^@@ -\S+ \+(\d+)/) { $$line = $$1; next }
		next unless s/^\+//;
		chomp;
		if (m{^\s*(//|/\*|\*)} && !m{https?://} && length > 72) {
			print "$$file:$$line: " . length . " columns: $$_\n";
			$$failed = 1;
		}
		$$line++;
		END { exit($$failed ? 1 : 0) }
	'

smtp-test:
	node_modules/.bin/ts-node src/app/email-sending/email-delivery.slow-test.ts

app:
	@$(call include_log_to)

	set -euo pipefail
	docker build \
		--progress=plain \
		$(DOCKER_BUILD_FLAGS) \
		--build-arg GIT_REVISION="$$(git rev-parse HEAD)" \
		--tag app \
		-f docker-services/app/Dockerfile \
		. |&
	log_to .tmp/logs/feedsubscription/docker-build-app.log

# This is targeted after the log rotation in logger, which happens around 01:02, but sometimes later
delmon-restart:
	@docker restart delmon |
	cat <(
		echo "Subject: RES delmon-restart"
		echo "From: RES <system@feedsubscription.com>"
		echo ""
	) - |
	$(NOTIFY)

logger:
	@$(call include_log_to)

	set -euo pipefail
	docker build \
		--progress=plain \
		$(DOCKER_BUILD_FLAGS) \
		--tag logger \
		docker-services/logger |&
	log_to .tmp/logs/feedsubscription/docker-build-logger.log

resolver:
	@$(call include_log_to)

	set -euo pipefail
	docker build \
		--progress=plain \
		$(DOCKER_BUILD_FLAGS) \
		--tag resolver \
		docker-services/resolver |&
	log_to .tmp/logs/feedsubscription/docker-build-resolver.log

resolver-check:
	@set -euo pipefail

	docker exec -it resolver dig @localhost feedsubscription.com
	docker exec -it resolver dig @localhost feedsubscription.com |
	grep -E "^;; Query time: [0-4] msec"

# cron @weekly
resolver-report:
	@cutoff=$$(date -d '7 days ago' +%F); \
	( \
		zcat -f .tmp/logs/feedsubscription/resolver.log* 2>/dev/null | \
		grep ' is NODATA-IPv4' | \
		awk -v cutoff="$$cutoff" \
			'substr($$1,1,10) >= cutoff {out=$$1; for(i=5;i<=NF;i++) out=out" "$$i; print out}' | \
		sort \
	) | \
	ifne -n echo '(none)' | \
	cat <( \
		echo "Subject: RES resolver-report"; \
		echo "From: RES <system@feedsubscription.com>"; \
		echo; \
	) - | \
	$(NOTIFY)

logger-list-packages:
	docker exec -it logger apk list -a |
	grep -P "^(syslog-ng|logrotate|tini)-\d"

smtp-out:
	@$(call include_log_to)

	set -euo pipefail
	docker build \
		--progress=plain \
		$(DOCKER_BUILD_FLAGS) \
		--tag smtp-out \
		docker-services/smtp-out |&
	log_to .tmp/logs/feedsubscription/docker-build-smtp-out.log

smtp-in:
	@$(call include_log_to)

	set -euo pipefail
	set -a
	source .env
	set +a
	docker build \
		--secret id=SMTP_IN_SASL_PASSWORD \
		--progress=plain \
		$(DOCKER_BUILD_FLAGS) \
		--tag smtp-in \
		docker-services/smtp-in |&
	log_to .tmp/logs/feedsubscription/docker-build-smtp-in.log

postilion:
	@$(call include_log_to)

	set -euo pipefail
	docker build \
		--progress=plain \
		$(DOCKER_BUILD_FLAGS) \
		--tag postilion \
		docker-services/postilion |&
	log_to .tmp/logs/feedsubscription/docker-build-postilion.log

# Generates a DKIM key pair for DKIM_DOMAIN into .tmp/opendkim-keys/.
# The DNS record to publish lands in .tmp/opendkim-keys/$(DKIM_DOMAIN).txt.
dkim-key:
	@set -euo pipefail
	[ -n "$(DKIM_DOMAIN)" ] || { echo "Usage: make dkim-key DKIM_DOMAIN=example.com"; exit 1; }
	[ ! -f ".tmp/opendkim-keys/$(DKIM_DOMAIN).private" ] || { echo "Key already exists: .tmp/opendkim-keys/$(DKIM_DOMAIN).private"; exit 1; }
	mkdir -p .tmp/opendkim-keys
	docker run --rm \
		--entrypoint sh \
		-v $(PWD)/.tmp/opendkim-keys:/keys \
		postilion \
		-c 'opendkim-genkey -b 2048 -d $(DKIM_DOMAIN) -s mail -D /keys \
			&& mv /keys/mail.private /keys/$(DKIM_DOMAIN).private \
			&& mv /keys/mail.txt /keys/$(DKIM_DOMAIN).txt'
	ls -l .tmp/opendkim-keys/$(DKIM_DOMAIN).*

# cron @reboot
start:
	docker compose --project-name res up --remove-orphans --detach

start-resolver:
	docker compose --project-name res up --remove-orphans --detach \
		-- resolver

start-app: app
	docker compose --project-name res up --remove-orphans --detach \
		-- app

start-delmon: app
	docker compose --project-name res up --remove-orphans --detach \
		-- delmon

start-logger: logger
	docker compose --project-name res up --remove-orphans --detach \
		-- logger

# RATE_LIMITING_DISABLED: api-test replays the whole register→confirm→login→reset
# flow from a single IP, so the per-IP limits would bite on a second `make api-test`
# within the window. `start-website` inherits this through its `start-api`
# prerequisite; the prod deploy path (`make app start`) does not, and an unset
# value means rate limiting is on. The api logs which state it started in.
start-api: compile test build-website website app
	export NODE_ENV="production"
	export RATE_LIMITING_DISABLED="true"
	docker compose --project-name res up --remove-orphans --force-recreate \
		-- resolver logger website api

start-website: build-website start-api

start-testblog:
	@echo 'Run this:'
	echo '  cd ~/tmp/testblog'
	echo '  make start'

stop:
	docker compose --project-name res down

restart: stop start

hashing-salt:
	tr -dc A-Za-z0-9 </dev/urandom | head -c 16 ; echo ''

reload-app:
	docker kill --signal=SIGHUP app

# cron @daily
update-tor-exit-node-blocklist:
	@raw=.tmp/nginx-blocklists/tor-exit-nodes.txt
	new=.tmp/nginx-blocklists/tor-exit-nodes.conf.new
	current=.tmp/nginx-blocklists/tor-exit-nodes.conf
	mkdir -p .tmp/nginx-blocklists

	function refresh_blocklist {
		# curl writes to a file rather than a pipe because a retry truncates the
		# file, whereas a pipe would keep the partial output of the failed attempt.
		curl -fsS --retry 3 --retry-all-errors --max-time 30 -o $$raw https://check.torproject.org/torbulkexitlist \
			|| { echo "Failed step: fetch"; return 1; }
		awk '{print "deny " $$0 ";"}' $$raw > $$new && [ "$$(wc -l < $$new)" -gt 100 ] \
			|| { echo "Failed step: validation ($$(wc -l < $$new) lines)"; return 1; }
		mv $$new $$current \
			|| { echo "Failed step: move"; return 1; }
		docker kill --signal=HUP website > /dev/null \
			|| { echo "Failed step: reload"; return 1; }
	}

	# host/etc/cron.d/res sets MAILTO="", so stderr has to travel in the
	# alert itself.
	if error=$$(refresh_blocklist 2>&1)
	then
		rm -f $$raw
	else
		rm -f $$raw $$new
		cat <( \
			echo "Subject: RES update-tor-exit-node-blocklist FAILED"; \
			echo "From: RES <system@feedsubscription.com>"; \
			echo; \
			echo "Could not refresh the Tor exit-node blocklist."; \
			echo; \
			echo "$$error"; \
			echo; \
			echo "Please try running the make command manually."; \
		) | $(NOTIFY)
	fi

# cron @weekly
reload-website:
	@docker kill --signal=SIGHUP website | \
	cat <( \
		echo "Subject: RES reload-website"; \
		echo "From: RES <system@feedsubscription.com>"; \
		echo; \
	) - \
	| $(NOTIFY)

# cron @weekly
restart-smtp-in:
	@docker restart smtp-in | \
	cat <( \
		echo "Subject: RES restart-smtp-in"; \
		echo "From: RES <system@feedsubscription.com>"; \
		echo; \
	) - \
	| $(NOTIFY)

# cron @weekly
restart-postilion:
	@docker restart postilion | \
	cat <( \
		echo "Subject: RES restart-postilion"; \
		echo "From: RES <system@feedsubscription.com>"; \
		echo; \
	) - \
	| $(NOTIFY)

purge-smtp-queue:
	docker exec -it smtp postsuper -d ALL

certbot:
	@$(call include_log_to)

	docker build \
		--progress=plain \
		$(DOCKER_BUILD_FLAGS) \
		--tag certbot \
		-f docker-services/certbot/Dockerfile \
		. |&
	log_to .tmp/logs/feedsubscription/docker-build-certbot.log

start-certbot: certbot
	docker compose --project-name res up --remove-orphans --detach \
		-- certbot

# NOTE: When changing certificate domains, clear or move ./.tmp/certbot/conf/
# first; the restart below re-mounts it into the container.
ssl:
	docker restart certbot
	docker exec certbot certbot certonly \
		--webroot --webroot-path /var/www/certbot \
		--domains feedsubscription.com \
		--domains www.feedsubscription.com \
		--expand \
		--rsa-key-size 4096 \
		--agree-tos \
		--non-interactive \
		--email gurdiga@gmail.com
	docker kill --signal=SIGHUP website

# Local-dev TLS for https://localhost.feedsubscription.com. Rerunnable; run
# once on a new Mac. Installs mkcert, creates and trusts a local CA, and
# writes the cert to the same paths where the website container expects the
# prod LE cert. api-test trusts the CA via NODE_EXTRA_CA_CERTS.
LOCAL_CERT_DIR=./.tmp/certbot/conf/live/feedsubscription.com

local-ssl:
	command -v mkcert > /dev/null || brew install mkcert
	mkcert -install
	mkdir -p $(LOCAL_CERT_DIR)
	rm -f $(LOCAL_CERT_DIR)/fullchain.pem $(LOCAL_CERT_DIR)/privkey.pem
	mkcert \
		-cert-file $(LOCAL_CERT_DIR)/fullchain.pem \
		-key-file $(LOCAL_CERT_DIR)/privkey.pem \
		localhost.feedsubscription.com
	cp $(LOCAL_CERT_DIR)/fullchain.pem $(LOCAL_CERT_DIR)/cert.pem
	grep -q 'localhost\.feedsubscription\.com' /etc/hosts \
		|| echo '127.0.0.1	localhost.feedsubscription.com' | sudo tee -a /etc/hosts
	docker kill --signal=SIGHUP website 2> /dev/null || true

# NOTE: Eleventy manages the website’s /dist/, so I’m puting the compiled
# scrips in its src/web-ui-scripts/ and let it take it from there. If I put
# them directly in /dist/, Eleventy removes them as extraneous.
WEB_UI_DEST_DIR=$(DOCUMENT_ROOT)/../src/web-ui-scripts/

web-ui:
	./src/web-ui/build-web-ui.sh dist/api/web-ui-scripts

web-ui-watch:
	mkdir -p $(WEB_UI_DEST_DIR)
	./src/web-ui/build-web-ui.sh $(WEB_UI_DEST_DIR) --watch=forever &

start-dev: web-ui-watch
	node_modules/.bin/nodemon src/api/server.ts

api-test:
	@set -a; source ./.env; set +a; \
	export TS_NODE_TRANSPILE_ONLY=true; \
	export NODE_EXTRA_CA_CERTS="$$(mkcert -CAROOT)/rootCA.pem"; \
	node_modules/.bin/mocha \
		--require ts-node/register \
		--reporter dot \
		--bail -R dot api-test.spec.ts

# Writes straight to DATA_DIR_ROOT, so the stack needn’t be running and no
# confirmation email goes out. Running it again leaves an existing account alone.
local-demo-account:
	@set -a; source ./.env; set +a; \
	export TS_NODE_TRANSPILE_ONLY=true; \
	node_modules/.bin/ts-node src/api/create-demo-account-cli.ts

# Tunnel local dev server to a public URL for receiving Paddle sandbox webhooks.
# Requires: brew install cloudflared
# After getting the public URL, set it as the sandbox notification destination:
#   https://sandbox-vendors.paddle.com/notifications-v2/ntfset_01kpgxpy4fm6nk6w0qj6s8jm1p
paddle-sandbox-webhook:
	cloudflared tunnel --url https://localhost.feedsubscription.com

snyk:
	snyk test

# cron @reboot
watch-app:
	@function handle_ENOTFOUND {
		while read -r _getaddrinfo _ENOTFOUND server_name; do
			echo "DEBUG: Trying to resolve $$server_name..."

			echo "DEBUG: nslookup from inside container"
			docker exec app nslookup $$server_name

			echo "DEBUG: nslookup from outside container"
			nslookup $$server_name
		done
	}

	tail -n0 --follow=name --retry .tmp/logs/feedsubscription/{app,api}.log |
	grep --line-buffered -E \
			-e '"severity":"(error|warning)"' \
			-e '"message":"Starting (cron|API server)' \
			-e '"message":"Sending report"' \
			-e '"message":"sendSampleEmail"' \
			-e '"message":"Blog RSS check"' \
			-e '"message":"heartbeat"' \
			-e '"message":"(New unconfirmed subscriber|Subscriber confirmed email)"' \
			-e '"message":"(New feed added|Feed updated|Feed deleted)"' \
			-e '"message":"(Unsubscribed)"' \
			-e '"message":"Deleted confirmation secrets' \
			-e '"message":"(User registered|User confirmed registration|User (requested|confirmed) password change|User logged in|Account deleted)"' \
		|
	while read -r _skip_timestamp _skip_namespace container_name_and_id json; do
		(
			container_name=$$(grep -Po '^[^[]+' <<<"$$container_name_and_id")
			severity=$$(jq -r .severity <<<"$$json")
			message=$$(jq -r .message <<<"$$json")
			reason=$$(jq -r .data.reason <<<"$$json")

			echo "Subject: RES $$container_name $$severity: $$message"
			echo "From: RES <system@feedsubscription.com>"
			echo
			jq . <<<"$$json"

			if [[ $$reason == "getaddrinfo ENOTFOUND"* ]]; then handle_ENOTFOUND <<<"$$reason"; fi

			if [[ $$message == "Feed updated" ]]; then
				echo "DIFF:"
				jq -r .data.diff <<<"$$json"
			fi
		) |
		$(NOTIFY);
	done \
	& disown

# cron @reboot
watch-website:
	@function url_decode {
		while read line; do
			line=$${line//%/\\x}
			line=$${line//+/ }
			echo -e $$line
		done
	}

	tail -n0 --follow=name --retry .tmp/logs/feedsubscription/website.log |
	grep -v -E '(bingbot|Googlebot)' |
	grep --line-buffered -F \
			-e 'GET /error?stack=' \
		|
	grep -v 'chrome-extension' |
	while read -r timestamp _2 _3 client_ip _5 _6 _7 _8 _9 url _11 _12 _13 referrer rest; do
		(
			echo "Subject: RES website error-log"
			echo "From: RES <system@feedsubscription.com>"; `# Gmail rewrites this to the authenticated account; filter on List-Id instead`
			echo ""
			echo "User-Agent: $$rest"
			echo "Client IP: $$client_ip"
			echo "Referrer: $$referrer"
			echo "Timestamp: $$timestamp"
			echo "URL: $$url" | url_decode
			echo "Whois:"
			whois $$client_ip | grep -iE '^(Address|StateProv|PostalCode|Country):' | sort -u | head -10 | sed 's/^/    /'
			echo "https://whois.com/whois/$$client_ip"
		) |
		$(NOTIFY);
	done \
	& disown

# cron @reboot
watch-smtp-out:
	@tail -n0 --follow=name --retry .tmp/logs/feedsubscription/smtp-out.log |
	grep --line-buffered -E \
			-e '(warning|error|fatal|panic|reject):' \
			-e ' POSTFIX STARTING UP ' \
			-e ' INFO (stopped|spawned): ' \
			-e ' (WARN|CRIT|ERR) ' \
		|
	grep --line-buffered -v 'from=<system@feedsubscription\.com>' |
	while read -r timestamp rest; do
		(
			echo "Subject: RES smtp-out $$timestamp"
			echo "From: RES <system@feedsubscription.com>"
			echo ""
			echo "$$rest"

			no_mx_regex="^.*no\ MX\ host\ for\ ([-a-z.]+).*$$"
			ns_error_regex="^.*Name\ service\ error\ for\ name=([-a-z.]+)\.*$$"

			if [[ $$rest =~ $$no_mx_regex ]] || [[ $$rest =~ $$ns_error_regex ]] ; then
				domain=$${BASH_REMATCH[1]}

				echo "--- DEBUG: A record from inside container"
				docker exec smtp-out nslookup "$$domain"

				echo "--- DEBUG: MX record from inside container"
				docker exec smtp-out nslookup -query=mx "$$domain"

				echo "--- DEBUG: A record from host"
				nslookup "$$domain"

				echo "--- DEBUG: MX record from host"
				nslookup -query=mx "$$domain"

			fi
		) |
		$(NOTIFY)
	done \
	& disown

# cron @reboot
#
# Watches the alert channel itself. This is the one place that still mails
# through ssmtp, and deliberately so: an alert about msmtp being broken
# cannot go out through msmtp. The two channels watch each other, since
# ssmtp relays through smtp-out, which msmtp does not touch.
#
# Gated like bin/notify, on a channel of its own: when Gmail throttled
# msmtp on 2026-12-01, this mailed one notice per lost alert, 458 of
# them, through smtp-out.
watch-msmtp:
	@tail -n0 --follow=name --retry /var/log/msmtp |
	grep --line-buffered -v 'exitcode=EX_OK' |
	while read -r line; do
		(
			echo "Subject: RES msmtp failed to send an alert"
			echo "From: RES <system@feedsubscription.com>"
			echo ""
			echo "$$line"
			echo
			echo "The alert that failed is lost: cron discards job output"
			echo "(MAILTO=\"\"), so /var/log/msmtp is the only record."
		) |
		if [ -t 1 ]; then cat; else $(ALERT_GATE) ssmtp | ifne ssmtp gurdiga@gmail.com; fi
	done \
	& disown

# Host config outside the containers: see host/README.md. Run on prod,
# as root. It overwrites what it installs, so run host-diff first.
host-install:
	@set -euo pipefail

	# Without it msmtp cannot authenticate, which silences every alert.
	test -s /etc/msmtp-password || {
		echo "/etc/msmtp-password is missing: see host/README.md" >&2
		exit 1
	}

	install -m 600 -o root -g root host/etc/msmtprc /etc/msmtprc
	install -m 644 -o root -g root host/etc/logrotate.d/msmtp /etc/logrotate.d/msmtp
	install -m 640 -o root -g mail host/etc/ssmtp/ssmtp.conf /etc/ssmtp/ssmtp.conf
	install -m 644 -o root -g root host/etc/apticron/mailrc /etc/apticron/mailrc
	install -m 644 -o root -g root host/etc/cron.d/apticron /etc/cron.d/apticron
	install -m 755 -o root -g root host/usr/local/sbin/apticron-sendmail /usr/local/sbin/apticron-sendmail
	install -m 644 -o root -g root host/etc/cron.d/res /etc/cron.d/res
	install -D -m 644 -o root -g root host/etc/systemd/journald.conf.d/retention.conf /etc/systemd/journald.conf.d/retention.conf
	systemctl restart systemd-journald

# Exits non-zero when the host has drifted from host/. The + lines are
# what host-install would put in place.
#
# The mask is for an msmtprc with the password inline, the way it was
# before passwordeval: the whole line goes, so no value can slip past.
host-diff:
	@set -o pipefail
	status=0
	for file in $$(cd host && find etc usr -type f | sort); do
		diff -u "/$$file" "host/$$file" |
		sed -E 's/^([-+ ][[:space:]]*password[[:space:]]).*/\1<hidden>/' ||
		status=1
	done

	# RES's jobs used to live in root's crontab. Any left there run twice.
	# Other projects' jobs are not drift.
	if crontab -l 2>/dev/null | grep -F rss-email-subscription; then
		echo "root's crontab still has RES jobs: they run twice" >&2
		status=1
	fi
	exit $$status

# cron @weekly
certbot-report:
	@(
		output=$$(ls -1t .tmp/logs/feedsubscription/certbot.log{,-*.gz} | \
			head -2 | \
			sort -r | \
			xargs zcat -f | \
			awk '/crond:/{buf=""} {buf=buf (buf==""?"":"\n") $$0} END{print buf}')

		if echo "$$output" | grep -qE '(error|ERROR|fail|FAIL|Failed to renew|Problem binding|An unexpected error)'; then
			subject="RES weekly-certbot FAILURE"
		else
			subject="RES weekly-certbot"
		fi

		echo "Subject: $$subject"
		echo "From: RES <system@feedsubscription.com>"
		echo
		echo "$$output"
	) 2>&1 |
	$(NOTIFY)

# cron @reboot
watch-delmon:
	@tail -n0 --follow=name --retry .tmp/logs/feedsubscription/delmon.log |
	while read -r _skip_timestamp _skip_namespace _skip_container_name_and_id json; do
		(
			echo "From: RES <system@feedsubscription.com>"

			if jq --exit-status <<<"$$json" &> /dev/null; then
				severity=$$(jq -r .severity <<<"$$json")
				message=$$(jq -r .message <<<"$$json")

				echo "Subject: RES delmon $$severity: $$message"
				echo

				jq . <<<"$$json"
			else
				echo "Subject: RES delmon non-JSON log record"
				echo

				wc --bytes <<<"$$json" | ts "bytes:"
				echo "$$json"
			fi
		) |
		$(NOTIFY)
	done \
	& disown

# This is to be run when delmon container died for some reason, and
# there are unprocessed qid-index entries.
delmon-catch-up:
	@source .env
	require=$${DATA_DIR_ROOT:?envar is missing}

	ls -1 $$DATA_DIR_ROOT/qid-index/ |
	while read qid; do
		grep -P "postfix/(smtp|qmgr)\[\d+\]: $$qid: .+ status=" .tmp/logs/feedsubscription/smtp-out.log
	done |
	tee /dev/stderr | # so that I can see that something is happening
	docker exec --interactive delmon node dist/app/delivery-monitoring

# cron @daily
list-qid-index:
	@source .env
	require=$${DATA_DIR_ROOT:?envar is missing}

	ls -1 $$DATA_DIR_ROOT/qid-index |
	grep -v "^total " |
	ifne -n echo '(empty)' |
	cat <(
		echo "Subject: RES list-qid-index"
		echo "From: RES <system@feedsubscription.com>"
		echo ""
	) - |
	$(NOTIFY)

delmon-dev:
	@DATA_DIR_ROOT=.tmp/docker-data ts-node ./src/app/delivery-monitoring

# cron 59 23 * * *
delivery-report:
	@function send_report() {
		(
			echo "Subject: RES delivery report"
			echo "From: RES <system@feedsubscription.com>"
			echo ""
			cat
		) \
		| $(NOTIFY)
	}

	export -f send_report

	bin/delivery-report day=`date +%F` .tmp/logs/feedsubscription/smtp-out.log 2>&1 |
	ifne -n echo '(empty)' |
	send_report

# cron 59 23 * * *
mailq-report:
	@function send_report() {
		(
			echo "Subject: RES mailq report"
			echo "From: RES <system@feedsubscription.com>"
			echo ""
			cat
		) \
		| $(NOTIFY)
	}

	export -f send_report

	docker exec smtp-out mailq |
	ifne -n echo '(empty)' |
	send_report

.PHONY: website
website:
	@$(call include_log_to)

	set -o pipefail
	docker build \
		--output type=docker \
		--progress=plain \
		$(DOCKER_BUILD_FLAGS) \
		--tag website \
		-f docker-services/website/Dockerfile \
		. |&
	log_to .tmp/logs/feedsubscription/docker-build-website.log

build-website:
	( cd ../feedsubscription.com && source ~/.nvm/nvm.sh && nvm use && make build-prod )
	rsync -avz --delete-after ../feedsubscription.com/dist/ website/html/

RCLONE_BINARY=$(shell which rclone || echo RCLONE_BINARY_NOT_FOUND)
RCLONE_CONFIG=~/.rclone.conf

# cron @weekly
backup: ${RCLONE_BINARY} ${RCLONE_CONFIG}
	@source .env
	DATA_DESTINATION="$$RCLONE_PATH/`date +%F-%H-%M-%S`"
	DATA_ARCHIVE="./data.tgz"
	DATA_DIR=".tmp/docker-data"
	LOGS_DIR=".tmp/logs/feedsubscription"
	LOGS_DESTINATION="$$RCLONE_PATH/logs"

	function upload_data() {
		echo ""
		echo "--- upload_data ---"
		echo ""

		tar -czf $$DATA_ARCHIVE --exclude='sessions' $$DATA_DIR
		du -sh $$DATA_DIR $$DATA_ARCHIVE

		rclone \
			--local-no-check-updated \
			--stats=0 \
			--verbose \
			copy $$DATA_ARCHIVE $$DATA_DESTINATION
	}

	function upload_logs() {
		echo ""
		echo "--- upload_logs ---"
		echo ""

		du -sh $$LOGS_DIR

		rclone \
			--local-no-check-updated \
			--stats=0 \
			--verbose \
			copy --no-traverse $$LOGS_DIR $$LOGS_DESTINATION
	}

	{
		time upload_data
		time upload_logs
	} 2>&1 |
	cat <(
		echo "Subject: RES backup"
		echo "From: RES <system@feedsubscription.com>"
		echo ""
		echo "$$DATA_DESTINATION"
	) - |
	$(NOTIFY)

	rm $$DATA_ARCHIVE

# cron @daily
backup-purge:
	@source .env
	rclone lsf $$RCLONE_PATH |
	sort |
	head --lines=-21 | # exlude last N days
	while IFS= read -r name; do
		name=$${name%/}
		echo "$$name"
		rclone purge "$$RCLONE_PATH/$$name" 2>&1
	done > .tmp/logs/feedsubscription/backup-purge.log
	cat <(
		echo "Subject: RES backup-purge"
		echo "From: RES <system@feedsubscription.com>"
		echo ""
	) <(
		cat .tmp/logs/feedsubscription/backup-purge.log |
		ifne -n echo '(empty)'
	) |
	$(NOTIFY)

# The privacy policy promises 12 months. logrotate alone can’t
# keep it: it only prunes names matching its current dateext, and
# rclone copy never deletes offsite. Local first, so the next backup
# has nothing old to re-upload. DRY_RUN=1 only lists.
purge-old-logs:
	@source .env
	report=.tmp/logs/feedsubscription/purge-old-logs.log
	status=0
	(
		set -euo pipefail

		if [ -n "$${DRY_RUN:-}" ]; then
			find .tmp/logs/feedsubscription -type f -mtime +365 -print
			rclone delete --dry-run --min-age 365d "$$RCLONE_PATH/logs" 2>&1
		else
			find .tmp/logs/feedsubscription -type f -mtime +365 -print -delete
			rclone delete --min-age 365d --verbose "$$RCLONE_PATH/logs" 2>&1
		fi
	) > $$report 2>&1 || status=$$?
	bin/mail-job-report purge-old-logs $$status $$report

# Delivery records name each recipient, so they get the same 12
# months as the logs. The reports page lists only the unarchived
# ones, about the last month, so nothing it shows goes. DRY_RUN=1
# only counts.
purge-old-deliveries:
	@report=.tmp/logs/feedsubscription/purge-old-deliveries.log
	status=0
	(
		set -euo pipefail
		shopt -s nullglob
		cutoff=`date -d '365 days ago' +%Y%m%d`
		count=0

		for path in .tmp/docker-data/accounts/*/feeds/*/deliveries/*; do
			name=`basename "$$path"`

			# Delivery IDs start with the date, as in 20240309-6060c1….
			[[ $$name =~ ^[0-9]{8}- ]] || continue
			[[ $${name:0:8} < $$cutoff ]] || continue

			# find rather than a recursive rm: given an empty path it
			# fails instead of deleting from the root.
			[ -n "$${DRY_RUN:-}" ] || find "$$path" -delete
			count=$$((count + 1))
		done

		echo "$$count deliveries from before $$cutoff"
	) > $$report 2>&1 || status=$$?
	bin/mail-job-report purge-old-deliveries $$status $$report

# cron @weekly, right after make backup. Keeps every backup from the
# last 35 days, which is the last five weekly ones, plus the first
# backup of each month for a year. Nothing older than 365 days stays:
# the privacy policy promises it. DRY_RUN=1 only lists.
#
# The two purges above run as prerequisites to share this cron line.
backup-purge-gfs: purge-old-logs purge-old-deliveries
	@source .env
	report=.tmp/logs/feedsubscription/backup-purge-gfs.log
	status=0
	(
		set -euo pipefail
		listing=`rclone lsf "$$RCLONE_PATH"`
		today=`date +%s`
		months_seen=" "
		kept=()

		for entry in `grep -v '^logs/' <<< "$$listing" | sort`; do
			name=$${entry%/}
			day=$${name:0:10}

			# A name that isn’t a date stops the job, loudly, rather
			# than being guessed at.
			timestamp=`date -d "$$day" +%s`
			days_old=$$(( (today - timestamp) / 86400 ))
			month=$${day:0:7}

			if [ $$days_old -le 35 ]; then
				kept+=("$$name")
			elif [ $$days_old -le 365 ] && [[ $$months_seen != *" $$month "* ]]; then
				kept+=("$$name")
			else
				echo "$${DRY_RUN:+would }delete: $$name"
				[ -n "$${DRY_RUN:-}" ] || rclone purge "$$RCLONE_PATH/$$name"
			fi

			months_seen+="$$month "
		done

		echo ""
		echo "kept $${#kept[@]}, oldest: $${kept[0]:-none}"
	) > $$report 2>&1 || status=$$?
	bin/mail-job-report backup-purge-gfs $$status $$report

${RCLONE_BINARY}:
	curl https://rclone.org/install.sh | sudo bash

${RCLONE_CONFIG}:
	rclone config

npm-update:
	@npm outdated && echo -e "✅ Everything is up-to-date.\n"

format-check:
	prettier --check 'src/**/*.ts'

format-check-quiet:
	@printf "Format check... "
	$(TIME) $(MAKE) format-check > /dev/null

clean:
	rm -rf website/html/ src/api/web-ui-scripts/ dist/

clean-docker: stop
	docker image rm --force app smtp-out smtp-in website certbot logger

init-data-dir:
	@require=$${DATA_DIR_ROOT:?envar is missing}

	set -e
	mkdir $$DATA_DIR_ROOT/feeds
	mkdir $$DATA_DIR_ROOT/accounts
	echo "Initialized data dir: $$DATA_DIR_ROOT"

# rsync runs without --delete, so these snapshots keep what prod has
# since deleted. That history is wanted, but the privacy policy caps
# it at 12 months, so whatever prod no longer has goes once it is a
# year old: deleted accounts and feeds, pruned deliveries and logs.
rsync-logs:
	@set -euo pipefail
	rsync -avz root@feedsubscription.com:src/rss-email-subscription/.tmp/logs/ .tmp/logs/
	find .tmp/logs/feedsubscription -type f -mtime +365 -print -delete

rsync-data:
	@set -euo pipefail
	rsync -avz root@feedsubscription.com:src/rss-email-subscription/.tmp/docker-data/ .tmp/docker-data/
	$(MAKE) --no-print-directory prune-local-data

# DRY_RUN=1 only lists.
prune-local-data:
	@set -euo pipefail
	cd .tmp/docker-data
	gone=../prune-local-data-gone.txt
	old=../prune-local-data-old.txt

	rsync -an --delete --itemize-changes \
		root@feedsubscription.com:src/rss-email-subscription/.tmp/docker-data/ ./ |
	sed -n 's/^\*deleting  *//p' > $$gone

	# One find over all the paths: there are tens of thousands, and a
	# process each took minutes.
	{ grep -v '/$$' $$gone || true; } |
	xargs -r -d '\n' sh -c 'find "$$@" -maxdepth 0 -type f -mtime +365' sh > $$old

	cat $$old
	[ -z "$${DRY_RUN:-}" ] || exit 0
	xargs -r -d '\n' sh -c 'find "$$@" -maxdepth 0 -type f -delete' sh < $$old

	# Deepest first, so a parent emptied by its children goes too.
	{ grep '/$$' $$gone || true; } |
	sort -r |
	xargs -r -d '\n' rmdir --ignore-fail-on-non-empty

sent-count: rsync-logs
	@$(MAKE) --no-print-directory sent-count-last-week |
		tail -1 |
		tee >( numfmt --grouping | ts "last week:  " | cat <(echo) - > /dev/stderr ) |
	cat - <(
		grep -Po "\d+(,\d+)+(?= \(updated on Mondays\))" "../feedsubscription.com/src/includes/my-footer.njk" |
		sed 's/,//g'
	) |
	paste -sd+ - | bc |
	numfmt --grouping |
	ts "grand total:"

sent-count-last-week: rsync-logs
	@ls -1t .tmp/logs/feedsubscription/app.log-*.gz |
	head -1 |
	xargs zcat -f |
	grep '"Sending report"' |
	cut -d ' ' -f 4- | # skip timestamps and stuff to get to the JSON record
	jq -s 'map(.data.report.sent) | add'

# cron 0 3 * * 0
#
# Kept clear of the @weekly restart-smtp-in and restart-postilion: --all
# removes a container caught stopped mid-restart, then its now-unused
# image, and the next make start fails for every service. On 2026-11-01
# that took postilion down for five days.
docker-prune:
	@docker system prune --all --force |
	cat <(
		echo "Subject: RES prune-docker-images"
		echo "From: RES <system@feedsubscription.com>";
		echo
		docker system df
		echo
	) - |
	$(NOTIFY)

git-pre-commit-hook:
	echo "#!/bin/sh" > .git/hooks/pre-commit
	echo "" >> .git/hooks/pre-commit
	echo "bash -i -c 'make pre-commit'" >> .git/hooks/pre-commit

# cron @weekly
list-sessions:
	@source .env
	require=$${DATA_DIR_ROOT:?envar is missing}

	ls -1 $$DATA_DIR_ROOT/sessions |
	grep -v "^total " |
	ifne -n echo '(empty)' |
	cat <(
		echo "Subject: RES list-sessions"
		echo "From: RES <system@feedsubscription.com>"
		echo ""
	) - |
	$(NOTIFY)

# cron 59 23 * * *
404-report:
	@grep -P "^`date +%F`.+\" 404 \d+ \"https://feedsubscription.com/" .tmp/logs/feedsubscription/website.log |
	sed -E -e 's/^\S+ \S+ \S+ //' |
	grep -v -E -s 'GET /(robots.txt|favicon.ico|.git|.env|.well-known|.vscode|info.php|sitemap.xml)' |
	grep -v -E -s 'Googlebot' |
	ifne -n echo '(empty)' |
	cat <( \
		echo "Subject: RES 404-report"; \
		echo "From: RES <system@feedsubscription.com>"; \
		echo; \
	) - |
	$(NOTIFY)

deno-notes:
	# Sat Dec 24 16:36:11 EET 2022
	# Gave Deno a quick shot
	# 1. fix imports:
	#     ls -1 src/**/*.ts | xargs sed -i -E -e "s/(import .* '\.[^']+).*/\1.ts';/" -e "s/(import .* ')([^.]+[^']+).*/\1npm:\2/" -e "s/(^} from '\.[^']+).*/\1.ts';/" -e "s|npm:node:|https://deno.land/std@0.170.0/node/|; s/(.+deno.land.+)';/\1.ts';/"
	#
	# 2. try running and fix everthing else:
	#     deno run -A --config tsconfig.json src/app/cron.ts # -- worked with a few fixes
	#     deno run -A --config tsconfig.json src/api/server.ts # -- failed because session-file-store
	#
	# Easy fixes: process.env, process.exit, process.argv, process.on

# cron @daily
unique-ips-report:
	@zcat -f .tmp/logs/feedsubscription/website.log* |
	grep -vF '[error]' | # skip error records
	grep -vP ' "[^"]+" \d+ \d+ "[^"]+" "[^"]*([Bb]ot|nmap).*"' | # skip bots
	grep -P ' "GET [^"]+" 200 ' | # only GET 200
	cut -d' ' -f4 | # ip
	sort -u |
	wc -l |
	cat <( \
		echo "Subject: RES unique-ips-report"; \
		echo "From: RES <system@feedsubscription.com>"; \
		echo; \
	) - |
	$(NOTIFY)

# brew install goaccess
# geoip comes from https://www.maxmind.com/en/accounts/852003/geoip/downloads
access-report: rsync-logs bot-list.txt
	bot_list_re="($$(cat bot-list.txt | paste -sd '|'))"

	zcat -f .tmp/logs/feedsubscription/website.log* |
	grep -vPi ".*$$bot_list_re.*" | # exclude some bots
	cut -d ' ' -f 4- |
	grep -P '^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}' | # rows that start with an IP
	grep -P '"GET /web-ui-scripts/web-ui/navbar.js HTTP/(1.1|2.0)" 200 \d+ "https://feedsubscription.com' | # greater probability of being a REAL user browser
	goaccess \
		-o .goaccess/report.html \
		--keep-last $${DAYS:-90} \
		--ignore-crawlers --unknowns-as-crawlers \
		--ignore-panel HOSTS \
		--ignore-panel ASN \
		--exclude-ip 95.65.96.65 \
		--exclude-ip 212.56.195.182 \
		--geoip-database .goaccess/GeoLite2-Country.mmdb \
		--log-format=COMBINED -
	open .goaccess/report.html

# cron @weekly
tracking-report: bot-list.txt
	@function url_decode {
		while read line; do
			line=$${line//%/\\x}
			line=$${line//+/ }
			echo -e $$line
		done
	}

	function debug_piepeline {
		if [ -v DEBUG ]; then
			tee /dev/stderr
		else
			cat
		fi
	}

	function debug_log() {
		local message=$$1

		if [ -v DEBUG ]; then
			echo "++ DEBUG $$message" > /dev/stderr
		fi
	}

	bot_list_re="($$(cat bot-list.txt | paste -sd '|'))"
	debug_log "bot_list_re: $$bot_list_re"

	days=$${DAYS:-7}
	start_date=$${START_DATE:-$$(date --date="$$(($$days - 1)) days ago" +%F)}
	end_date=$${END_DATE:-$$(date +%F)}
	debug_log "date range: $$start_date..$$end_date"

	ls -t1r .tmp/logs/feedsubscription/website.log* |
	xargs zcat -f |
	awk -v start="$$start_date" -v end="$$end_date" '{date=substr($$1,1,10); if (date>=start && date<=end) print}' |
	grep -vPi ".*$$bot_list_re.*" | # exclude some bots
	grep -vP ': (95.65.96.65) ' | # exclude some IPs
	grep -vP ': 40\.9[2-4]\.\d+\.\d+ - - ' | # exclude Office 365 IP ranges mail.protection.outlook.com 40.92.0.0/15
	grep -vF ' "https://feedsubscription.com/dW5zdWJzY3?id=' | # exclude reqs w/ obfuscated referrer, cause they ain’t humans
	grep -vF ' "https://feedsubscription.com/?from=fzbvy-abbgfe' | # exclude reqs w/ obfuscated referrer, cause they ain’t humans
	grep -P "(?<=GET /track\?data=)\S+" |
	cut --delimiter=' ' --fields=1,4,10,14 | # select: timestamp, ip, request, referrer
	sed \
		-e 's|/track?data=||' \
		-e 's|https://feedsubscription.com||' \
		-e 's|https://www.feedsubscription.com||' \
		-e 's/00:00 //' \
		-e 's/T/ /' \
	| # remove noise
	url_decode |
	grep -v '"vid":"vlad"' | # exclude myself
	grep -v '"referrer":"http://baidu.com/"' | # baidu crawler?
	(
		tee \
			>( wc -l | ts "total events" ) \
			>( grep -Po '(?<="vid":")[^"]+' | sort -u | wc -l | ts "uniq vids" ) \
			>( grep -Po '(?<="referrer":)".*?"' | grep -vE '^"/' | sort | uniq -c | ts "referrer") \
			>( grep -Po '(?<="vid":")[^"]+' | sort | uniq -c ) \
			>( grep -Po '(?<="tid":")[^"]+' | sort | ts "click" | uniq -c ) \
			>( grep -Po '(?<="tid":")(b-homepage-create-account|l-(free|ppu)-link)' | sort | ts "click" | uniq -c ) \
			>( grep -Po '(?<="event":")[^"]+' | sort | uniq -c )
	) 2>&1 |
	cat <(
		echo "Subject: RES tracking-report $$start_date..$$end_date"
		echo "From: RES <system@feedsubscription.com>"
		echo
	) - |
	$(NOTIFY)

bot-list.txt: .tmp/logs/feedsubscription/website.log*
	@base_re='\w*(bot|crawler|spider)\w*'

	zcat -f $^ |
	grep -Eoi '" [0-9]+ [0-9]+ ".*'"$$base_re" | # only lines with something-BOT-something in the UA string (or referrer)
	grep -Eoi "$$base_re" |
	cat <(
		# Known non-humans
		echo "Chrome-Lighthouse"
		echo "Google-InspectionTool"
		echo "GoogleImageProxy"
		echo "HeadlessChrome"
		echo "scaninfo@paloaltonetworks.com"
		echo "Feedly"
		echo "Go-http-client"
		echo "Nmap Scripting Engine"
		echo "facebookexternalhit"
		echo "facebookcatalog"
		echo "YahooMailProxy"
		echo "InternetMeasurement"
		echo "zgrab"
		echo "baidu.com"
		echo "CFNetwork"
	) - |
	sort --unique --ignore-case > $@

# A DigitalOcean firewall filters traffic before ufw, so a new public
# port has to be opened there too. Its rules are managed by a script
# outside this repo, which overwrites manual changes.
#
# cron @reboot
ufw-config:
	# This is necessary for the app and api containers to be able to
	# access host’s external IP, which is needed when checking our own RSS
	# feed.

	ufw allow 80/tcp
	ufw allow 443/tcp

	# postilion mail submission
	ufw allow 587/tcp

delivery-duration:
	@echo $${DELIVERY_DIR:?Missing envar}

	ls -1 "$$DELIVERY_DIR"/*/*.json | wc -l | ts 'items:'

	jq -r '.logRecords[].timestamp' "$$DELIVERY_DIR"/*/*.json |
	sort -u |
	(
		tee \
			>( head -1 | ts 'begin:' > /dev/stderr ) \
			>( tail -1 | ts 'end:  ' > /dev/stderr )
	) > /dev/null

# #auth #users #logge
logins-in-last-month:
	@from_date="$$(date '+%F' --date='1 month ago')T00:00:00+00:00"

	zcat -f .tmp/logs/feedsubscription/api.log* |
	grep '"User logged in"' |
	while read timestamp _1 _2 json; do
		if [[ "$$timestamp" > "$$from_date" ]]; then
			jq -r .data.email <<<"$$json";
		fi;
	done |
	sort -u |
	grep -vE '(gurdiga|woffca)' |
	tee >(
		wc -l | ts "
		total:"
	)

# run weekly in dev env
docker-image-check:
	@$(COMPOSE_CONFIG) --images |
	sort -u |
	if [ -v ONLY ]; then
		grep -E "$${ONLY}";
	elif [ -v SKIP ]; then
		grep -vE "$${SKIP}";
	else
		cat;
	fi |
	while read image; do
		echo "====================== $$image ======================"
		docker scout cves --exit-code "$$image"
	done

all-images: app certbot logger smtp-in smtp-out postilion website resolver

fresh-images:
	$(MAKE) DOCKER_BUILD_FLAGS=--no-cache all-images

user-list:
	@counter=1
	ls -1t .tmp/docker-data/accounts/*/account.json |
	while read account_json; do
		if ! jq --exit-status .confirmationTimestamp $$account_json > /dev/null; then
			continue
		fi

		dir=$$(dirname $$account_json)

		if ! ls $$dir/feeds/*/deliveries/* &> /dev/null; then continue; fi;

		account_id=$$(basename $$dir)

		skip_accounts="
			5a7c0ad6adc03c53b13a5903535c79df8aa0d3706bb9a60a1408331bab7abd30 gurdiga@gmail.com
		"

		if grep -F "$$account_id" <<<"$$skip_accounts" > /dev/null; then continue; fi

		jq -r \
			--arg counter "$$counter" \
			--arg account_id "$$account_id" \
			'. | [$$counter, .confirmationTimestamp, .email, $$account_id] | @tsv' \
			$$account_json

		ls -1 $$dir/feeds |
		while read feed; do
			if ! ls $$dir/feeds/$$feed/deliveries/* &> /dev/null; then continue; fi

			delivery_count=$$(ls -1 $$dir/feeds/$$feed/deliveries | wc -l)
			last_delivery_date=$$(ls -1t $$dir/feeds/$$feed/deliveries | head -1 | cut -d'-' -f1)
			last_delivery_date_pretty=$$(/bin/date -jf '%Y%m%d' '+%Y-%m-%d' $$last_delivery_date)

			echo "$$feed: $$delivery_count $$last_delivery_date_pretty"
		done

		counter=$$((counter+1))

		echo
	done

docker-registry:
	docker run --detach -p 127.0.0.1:5000:5000 --restart=always --name registry registry:2

update-docker-scout:
	@latest_tag=$$(curl --silent https://api.github.com/repos/docker/scout-cli/tags | jq -r '.[].name' | sort | tail -1)
	echo "latest_tag: $$latest_tag"

	export DOCKER_HOME=/Applications/Docker.app/Contents/Resources
	echo "installing to $$DOCKER_HOME"

	curl -sSfL https://raw.githubusercontent.com/docker/scout-cli/$$latest_tag/install.sh | sudo sh -s --

decode-ua:
	@: $${UA:?Missing envar}

	node -p 'require("ua-parser-js")(process.env.UA)'

hash-email:
	@: $${FEED_ID:?Missing envar} $${EMAIL:?Missing envar}

	feed_hashing_salt=$$(jq -r .hashingSalt .tmp/docker-data/accounts/*/feeds/$$FEED_ID/feed.json)

	if [ -z "$$feed_hashing_salt" ]; then
		echo -e "\n${ERROR}Feed not found?\n"
		exit 1
	fi

	echo "feed_hashing_salt: $$feed_hashing_salt"
	echo "email: $$EMAIL"

	ts-node -pe "import {hash} from './src/shared/crypto'; hash('$$EMAIL', '$$feed_hashing_salt')"

# cron @weekly
purge-demo-feeds:
	@: quiet
	{
		grep -l .tmp/docker-data/accounts/*/account.json -e '"email": "demo@feedsubscription.com",' |
		xargs --no-run-if-empty dirname |
		xargs --no-run-if-empty -I{} rm -rfv {}/feeds |
		sed 's|.tmp/docker-data/accounts/fe95d2f305d7ba5dcd955a9f2083d7faab76e42d98f52d2e6583380c4600cd0e/||' |
		ifne -n echo '(empty)'
		echo
		docker exec api node dist/api/seed-demo-feeds-cli.js 2>&1
	} |
	cat <( \
		echo "Subject: RES purge-demo-feeds"; \
		echo "From: RES <system@feedsubscription.com>"; \
		echo; \
	) - |
	$(NOTIFY)

show-certificate-date:
	echo | openssl s_client -connect feedsubscription.com:443 | openssl x509 -noout -dates

extend-trial:
	@: quiet
	: $${SUB_ID:?Missing envar as sub_longBlahBlah}
	: $${TRIAL_END:?Missing envar as %F date string}
	: $${PADDLE_API_KEY:?Missing envar}
	: $${PADDLE_ENVIRONMENT:?Missing envar: sandbox or production}

	PADDLE_API_BASE=$$([ "$$PADDLE_ENVIRONMENT" = "production" ] && echo "https://api.paddle.com" || echo "https://sandbox-api.paddle.com")

	curl -s -X PATCH $$PADDLE_API_BASE/subscriptions/$$SUB_ID \
		-H "Authorization: Bearer $$PADDLE_API_KEY" \
		-H "Content-Type: application/json" \
		-d "{\"trial_ends_at\": \"$${TRIAL_END}T00:00:00Z\"}"

# This presumes the local app running the latest code, and will compare
# the bundle with the prod version.
check-for-bundle-change:
	@set -euo pipefail
	wget \
		https://feedsubscription.com/web-ui-scripts/web-ui/subscription-form.js \
		https://localhost.feedsubscription.com/web-ui-scripts/web-ui/subscription-form.js

	diff -u subscription-form.js* | ifne -n echo -e '\n✅ No change in the output bundle.\n'

	rm subscription-form.js*

esbundle-upgrade-check: check-for-bundle-change

gurdiga-com-visits-per-month:
	@bot_list_re="($$(cat bot-list.txt | paste -sd '|'))"

	zcat -f .tmp/logs/feedsubscription/website.log* |
	grep -P '"GET /web-ui-scripts/web-ui/subscription-form.js HTTP/(1.1|2.0)" 200 \d+ "https://gurdiga.com' |
	grep -vPi ".*$$bot_list_re.*" |
	grep -Po '\d{4}-\d{2}' |
	sort |
	uniq -c

# NOTE: This exists because some of *.olc.protection.outlook.com fail to
# resolve as per dnsmasq.log:
#
# dnsmasq[1]: query[A] hotmail-com.olc.protection.outlook.com from 10.5.5.9
# dnsmasq[1]: forwarded hotmail-com.olc.protection.outlook.com to 8.8.8.8
# dnsmasq[1]: reply hotmail-com.olc.protection.outlook.com is NODATA-IPv4
#
# The output is to be appended to ./.tmp/resolver/etc/hosts
# NOTE: Run `docker restart resolver` for the update to take effect
resolver-hosts:
	@: quiet

	domains='
		outlook-com.olc.protection.outlook.com
		hotmail-com.olc.protection.outlook.com
		live-com.olc.protection.outlook.com
	'

	for domain in $$domains; do
		host -4T $$domain |
		cut -d' ' -f4 |
		sed "s/$$/\t"$$domain"/"
	done

# cron @weekly
open-ports-report:
	@: quiet
	report_dir=.tmp/open-ports-report
	last_report=$$report_dir/last
	current_report=$$report_dir/current

	mkdir -p $$report_dir

	# Report only what the internet can reach: loopback binds are excluded,
	# and so are the [::] ones while there is no global IPv6 address to reach
	# them on -- those come back on their own if IPv6 connectivity appears.
	# A bind that moves off loopback still shows up, under its new address.
	if ip -6 addr show scope global | grep -q .; then
		ss_args=(-tlnpH 'not src 127.0.0.0/8 and not src [::1]')
	else
		ss_args=(-4tlnpH 'not src 127.0.0.0/8')
	fi

	# Keep only state, addresses, and program name: PIDs, fds, and the
	# accept-queue counters change on their own and would report as a diff.
	report_body=$$(
		ss "$${ss_args[@]}" |
		sed -E 's#users:\(\("([^"]+)".*#\1#' |
		awk '{print $$1, $$4, $$5, $$6}' |
		sed -E 's/[[:space:]]+$$//' |
		sort |
		tee >(
			grep '^LISTEN' |
			wc -l | ts "
			total:"
		)
	)

	printf '%s\n' "$$report_body" > $$current_report

	if [ -t 1 ]; then
		cat $$current_report
	else
		if [ ! -f $$last_report ] || ! cmp -s $$current_report $$last_report; then
			cat <(
				echo "Subject: RES open-ports-report"
				echo "From: RES <system@feedsubscription.com>"
				echo ""
			) $$current_report | $(NOTIFY)
		fi
	fi

	cp $$current_report $$last_report

compare-subscription-form-bundle-after-esbundle-update:
	@(
		set -euo pipefail
		wget \
			https://feedsubscription.com/web-ui-scripts/web-ui/subscription-form.js \
			https://localhost.feedsubscription.com/web-ui-scripts/web-ui/subscription-form.js && \
		diff -u subscription-form.js* |&
		ifne -n echo '✅ No change in the bundle'
	)

	echo
	rm -fv ./subscription-form.js*
	echo

# Helper functions

define include_log_to
	function log_to() {
		local log_file=$$1

		ts '%Y-%m-%dT%T%z' |
		tee --append "$$log_file"
	}

	export -f log_to
endef

# 50 23 28 * * # not using @monthly because I need it to complete before backup begins
archive-old-deliveries:
	@set -euo pipefail

	# When run on Jan 1, we’ll get Nov
	month=$${MONTH:-`date --date='32 days ago' +%Y%m`}

	find .tmp/docker-data/accounts/*/feeds/*/deliveries -type d -name "$$month*" |
	sort |
	while read dir; do
		echo "$${dir/.tmp\/docker-data\/accounts\/''}"
		tar czf "$$dir.tgz" "$$dir" && printf "...archived" || printf "...failed"
		rm -rf "$$dir" && printf "...deleted" || printf "...failed"
		echo ""
	done |
	cat <(
		echo "Subject: RES $@"
		echo "From: RES <system@feedsubscription.com>"
		echo ""
		echo "month $$month"
		echo ""
	) - |
	$(NOTIFY)

.PHONY: dns-update
dns-update:
	@./dns/update.sh
