#!/bin/sh
# Bring the database up to date, then start the server. Safe on every boot:
# `migrate deploy` only applies migrations that have not run yet.
#
# prisma is a dependency of @there-and-back/core, and pnpm does not hoist its
# binary to the root, so it is called from that package's node_modules.
set -e

echo "Applying database migrations..."
packages/core/node_modules/.bin/prisma migrate deploy \
  --schema packages/core/prisma/schema.prisma

echo "Starting There & Back..."
exec node apps/server/dist/index.js
