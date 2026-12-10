#!/usr/bin/env bash
set -euo pipefail
# Works both in the Replit workspace (Run button) and when published.
# Published apps get REPLIT_DEPLOYMENT and REPLIT_DOMAINS; the workspace gets REPLIT_DEV_DOMAIN.
port="${PORT:-3000}"
published="${REPLIT_DOMAINS:-}"
published="${published%%,*}"
if [ -n "${REPLIT_DEPLOYMENT:-}" ] && [ -n "${BOB_PUBLIC_ORIGIN:-}" ]; then
  # A custom domain (like bob.example.com): set BOB_PUBLIC_ORIGIN=https://bob.example.com in Replit Secrets.
  domain="${BOB_PUBLIC_ORIGIN#https://}"
  domain="${domain#http://}"
  domain="${domain%%/*}"
elif [ -n "${REPLIT_DEPLOYMENT:-}" ] && [ -n "$published" ]; then
  domain="$published"
else
  domain="${REPLIT_DEV_DOMAIN:-$published}"
fi
: "${domain:?Replit address is missing}"
export BOB_HOST=0.0.0.0 BOB_PORT="$port" BOB_ORIGIN="https://$domain"
# With GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Replit Secrets, everyone signs in with Google and gets
# their own database. Set BOB_DEMO=1 to ignore those secrets and run a demo with private guest accounts.
if [ "${BOB_DEMO:-}" = "1" ]; then unset GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET OPENAI_API_KEY ANTHROPIC_API_KEY; fi
echo "Starting Bob at $BOB_ORIGIN on port $port"

NODE=".local/node24/node_modules/node/bin/node"
if [ -x "$NODE" ] && [ -d node_modules ]; then
  # Published app: everything was installed during the build step.
  exec "$NODE" server.mjs
fi
exec npm exec --yes --package=node@24 --package=pnpm@11.25.0 -- sh -c 'CI=true pnpm install --frozen-lockfile --store-dir .local/share/pnpm/store && exec node server.mjs'
