# syntax=docker/dockerfile:1

# Engineering Pulse: one Node 22 process serving the API and the dashboard, SQLite on a volume at
# /data. Stages: deps (production node_modules), build (TypeScript → dist, dashboard → web/dist),
# runtime (non-root).
# deps and runtime share a base image so better-sqlite3's native binary matches at runtime.

# Pinned by digest (multi-arch index) so rebuilds are reproducible; update deliberately.
ARG NODE_IMAGE=node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb

FROM ${NODE_IMAGE} AS base
WORKDIR /app
# Compilers are only a fallback for better-sqlite3 when no prebuilt binary matches.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json .npmrc ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/

FROM base AS deps
RUN npm ci --omit=dev && npm cache clean --force

FROM base AS build
RUN npm ci
COPY tsconfig.base.json ./
COPY shared/tsconfig.json shared/
COPY shared/src shared/src
COPY server/tsconfig.json server/
COPY server/src server/src
RUN npx tsc -b server
COPY web/index.html web/vite.config.ts web/
COPY web/public web/public
COPY web/src web/src
RUN npm run build -w web

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/data/engineering-pulse.db
WORKDIR /app
# Application files stay owned by root: the app user can read them but not change them.
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY shared/package.json shared/
COPY --from=build /app/shared/dist shared/dist
COPY server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist
RUN mkdir /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 3000
# Readiness: the database answers and is fully migrated. No curl in the slim image, so Node's fetch.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/readyz`).then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "server/dist/server.js"]
