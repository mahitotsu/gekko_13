# syntax=docker/dockerfile:1
# Node のサービス（顧客のアプリ、営業 AI エージェント）で共通のイメージ。SERVICE で動かすサービスを選ぶ。
# Node.js 24 の型の取り除きで、TypeScript をそのまま動かす。文脈はリポジトリの直下で、写すものは .dockerignore で絞る。
# 依存のプルと画面のビルドは、ビルドする側の CPU（BUILDPLATFORM）のステージで動かすので、arm64 のイメージもエミュレーションなしで作れる。
# npm のキャッシュは BuildKit に置く。依存の層とコードの層を分け、コードだけを直したときは、依存の層をリトライしない。
# 既定のイメージの依存は JavaScript だけで、CPU に依らない（CPU ごとの部品が入ると、ここで止める）。
# 営業 AI エージェントだけは、Claude Code の本体を入れた別のイメージ（--target sales-agent）にする。
# フェーズ D の D1-b-2 のプローブとテストの本体は、別のイメージ（--target scenarios）にする。AWS の検証のときだけ動かす（aws/scenarios.yaml）。
# spire-server の CLI を写す。AWS では、server のタスクの registrar（scripts/spire-registrar.sh）が使う。版は aws/deploy.sh と揃える。
ARG SPIRE=1.15.3
FROM ghcr.io/spiffe/spire-server:${SPIRE} AS spire

FROM --platform=$BUILDPLATFORM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
# 任意の依存（CPU ごとの部品。Agent SDK の Claude Code の本体など）は入れない
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev --omit=optional --ignore-scripts --no-audit --no-fund \
    && test -z "$(find node_modules -name '*.node')"

# 営業 AI エージェントの依存。Agent SDK の Claude Code の本体（動かす側の CPU の musl 版）を入れる
FROM --platform=$BUILDPLATFORM node:24-alpine AS agent-deps
ARG TARGETARCH
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm case "$TARGETARCH" in amd64) cpu=x64 ;; arm64) cpu=arm64 ;; *) echo "知らない CPU: $TARGETARCH" >&2; exit 2 ;; esac; \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund --os=linux --cpu="$cpu" --libc=musl \
    && test -d "node_modules/@anthropic-ai/claude-agent-sdk-linux-$cpu-musl"

# プローブとテストの本体の依存。vitest の CPU ごとの部品（rollup など）があるので、動かす側の CPU の musl 版を入れる
FROM --platform=$BUILDPLATFORM node:24-alpine AS scenarios-deps
ARG TARGETARCH
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm case "$TARGETARCH" in amd64) cpu=x64 ;; arm64) cpu=arm64 ;; *) echo "知らない CPU: $TARGETARCH" >&2; exit 2 ;; esac; \
    npm ci --ignore-scripts --no-audit --no-fund --os=linux --cpu="$cpu" --libc=musl

FROM --platform=$BUILDPLATFORM node:24-alpine AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts --no-audit --no-fund
COPY packages packages
COPY services/customer-app services/customer-app
RUN cd services/customer-app && npx --no-install vite build --logLevel error

FROM node:24-alpine AS runtime
COPY --from=spire /opt/spire/bin/spire-server /usr/local/bin/spire-server
WORKDIR /app

# 営業 AI エージェント（--target sales-agent）。本物の Claude で動かすときに使う
FROM runtime AS sales-agent
COPY --from=agent-deps /app/node_modules node_modules
COPY package.json ./
COPY scripts/spire-registrar.sh scripts/helper-conf.sh scripts/
COPY packages packages
COPY services/sales-agent services/sales-agent
ENV SERVICE=sales-agent
CMD ["sh", "-c", "exec node services/${SERVICE}/src/main.ts"]

# プローブとテストの本体（--target scenarios）。probe は同じタスクの子のプロセスで動かす（PROBE_MODE=process）
FROM runtime AS scenarios
COPY --from=scenarios-deps /app/node_modules node_modules
COPY package.json tsconfig.json vitest.scenarios.config.ts ./
COPY test/scenarios test/scenarios
ENV PROBE_MODE=process
CMD ["node_modules/.bin/vitest", "run", "--config", "vitest.scenarios.config.ts", "test/scenarios/d1.test.ts"]

# 既定のイメージ（顧客のアプリ、スクリプトの営業 AI エージェント、ほかの部品）。最後のステージにして、--target なしで作る
FROM runtime AS app
COPY --from=deps /app/node_modules node_modules
COPY package.json ./
COPY scripts/spire-registrar.sh scripts/helper-conf.sh scripts/
COPY packages packages
COPY services/customer-app services/customer-app
COPY services/sales-agent services/sales-agent
COPY --from=web /app/services/customer-app/dist services/customer-app/dist
CMD ["sh", "-c", "exec node services/${SERVICE}/src/main.ts"]
