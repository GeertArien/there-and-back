# There & Back: one container that runs the API and serves the web app. The
# SQLite database lives on a mounted volume at /data.
#
# Three stages:
#   build    - install everything and build core, server, mcp and the web app (needs devDeps).
#   proddeps - a clean production-only install plus the generated Prisma client.
#   runtime  - the proddeps tree plus the compiled output; no build tooling shipped.

FROM node:22-alpine AS base
RUN corepack enable
WORKDIR /app

# ---- Build stage -------------------------------------------------------------
FROM base AS build
COPY . .
RUN pnpm install --frozen-lockfile
# prisma generate, core, server and mcp (tsup bundles core into the last two),
# and the web app (Vite, into apps/web/dist).
RUN pnpm build

# ---- Production dependencies -------------------------------------------------
FROM base AS proddeps
COPY . .
RUN pnpm install --prod --frozen-lockfile
# The Prisma client is generated code, so generate it into these node_modules.
RUN pnpm --filter @there-and-back/core exec prisma generate

# ---- Runtime stage -----------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATABASE_URL=file:/data/there-and-back.db

# Production dependencies, Prisma client, schema and migrations.
COPY --from=proddeps /app /app
# The compiled output (the proddeps stage never built it).
COPY --from=build /app/apps/server/dist ./apps/server/dist
# The built web app; the server serves it from ../web/dist next to its own dist.
COPY --from=build /app/apps/web/dist ./apps/web/dist
# The MCP program, started by an MCP client with
#   docker exec -i <container> node packages/mcp/dist/index.js
COPY --from=build /app/packages/mcp/dist ./packages/mcp/dist

RUN mkdir -p /data
VOLUME ["/data"]

COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

# Which build this is, shown by /api/health and the first log line. Declared
# last so a new commit does not invalidate the cached layers above.
ARG GIT_COMMIT=""
ARG BUILD_DATE=""
ARG GIT_TAG=""
ENV GIT_COMMIT=$GIT_COMMIT \
    BUILD_DATE=$BUILD_DATE \
    GIT_TAG=$GIT_TAG

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s \
  CMD wget -qO- http://localhost:3000/api/health || exit 1

ENTRYPOINT ["docker-entrypoint.sh"]
