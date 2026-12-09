#!/usr/bin/env bash
set -euo pipefail
: "${REPLIT_DEV_DOMAIN:?Replit preview address is missing}"
export BOB_HOST=0.0.0.0 BOB_PORT=3000 BOB_ORIGIN="https://$REPLIT_DEV_DOMAIN"
unset GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET OPENAI_API_KEY
exec npm exec --yes --package=node@24 --package=pnpm@11.25.0 -- sh -c 'CI=true pnpm install --frozen-lockfile --store-dir .local/share/pnpm/store && exec node server.mjs'
