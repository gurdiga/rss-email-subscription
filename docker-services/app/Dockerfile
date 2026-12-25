# Tag and digest travel together in one ARG so they cannot be overridden apart
# and silently desync — the digest would win and the tag would be a decoration.
# Index digest, not per-arch: it still resolves per-arch, so the same pin works
# on an arm64 laptop and an amd64 server.
ARG NODE_IMAGE=node:22.24-alpine3.25@sha256:2dcba0c1231f6aeb65339ab6c76a46f4c1e5f697de5a48243abdcbf50edbc498
ARG OPENSSL_VERSION=3.5.10-r0
ARG BUSYBOX_VERSION=1.38.0-r13
ARG GIT_REVISION

### --- build
FROM ${NODE_IMAGE} AS build
ARG OPENSSL_VERSION
ARG BUSYBOX_VERSION
ARG GIT_REVISION

RUN apk update --no-cache \
 && apk upgrade --no-cache \
 && apk add --no-cache --upgrade \
    "openssl=${OPENSSL_VERSION}" \
    "busybox=${BUSYBOX_VERSION}"

WORKDIR /code

ENV NPM_CONFIG_AUDIT=false \
    NPM_CONFIG_FUND=false \
    NPM_CONFIG_PROGRESS=false

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src/ ./src/

RUN ./node_modules/.bin/tsc -p tsconfig.json
RUN ./node_modules/.bin/tsc -p src/web-ui/tsconfig.json

RUN ./src/web-ui/build-web-ui.sh dist/api/web-ui-scripts

RUN ./node_modules/.bin/esbuild \
  --minify \
  --sourcemap \
  src/web-ui/subscription-form.ts \
  --outfile=dist/api/web-ui-scripts/web-ui/subscription-form.js

RUN echo "${GIT_REVISION:?GIT_REVISION is not set}" > dist/api/version.txt

# Reduce runtime image install time: keep only prod deps in builder
RUN npm prune --omit=dev

### --- run
FROM ${NODE_IMAGE}
ARG OPENSSL_VERSION
ARG BUSYBOX_VERSION

ENV NODE_OPTIONS=--dns-result-order=ipv4first

VOLUME /data
WORKDIR /code

RUN apk update --no-cache \
 && apk upgrade --no-cache \
 && apk add --no-cache --upgrade \
    "openssl=${OPENSSL_VERSION}" \
    "busybox=${BUSYBOX_VERSION}"

# Nothing in this stage needs npm, npx, yarn or corepack.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
    /opt/yarn-v* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg

COPY --from=build /code/dist ./dist
COPY --from=build /code/node_modules ./node_modules
