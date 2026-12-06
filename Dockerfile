# Template: Node app (SvelteKit adapter-node) with pnpm, SQLite (better-sqlite3) in a /app/data volume.
# Build happens on GitHub Actions, never on the server (1 GB RAM).
FROM node:24-slim AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS deps
# Only needed for native modules (better-sqlite3…) without a prebuilt binary.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
	&& rm -rf /var/lib/apt/lists/*
RUN CI=true pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm build

FROM deps AS prod-deps
RUN CI=true pnpm install --frozen-lockfile --prod

FROM node:24-slim
WORKDIR /app
# PROTOCOL_HEADER/HOST_HEADER: the app sits behind Caddy (SvelteKit adapter-node needs them for
# correct URLs, secure cookies and form actions).
ENV NODE_ENV=production \
	PORT=3000 \
	PROTOCOL_HEADER=x-forwarded-proto \
	HOST_HEADER=x-forwarded-host
COPY --from=prod-deps /app/node_modules node_modules
COPY --from=build /app/build build
COPY package.json ./
RUN mkdir -p data && chown node:node data
# uid 1000 → on the server: sudo chown 1000:1000 ~/<app>/data
USER node
VOLUME /app/data
EXPOSE 3000
CMD ["node", "build"]
