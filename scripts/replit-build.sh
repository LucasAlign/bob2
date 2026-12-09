#!/usr/bin/env bash
# Publish (deployment) build step: install Node 24 and Bob's packages ahead of time,
# so the published app opens its port within seconds instead of downloading at start.
set -euo pipefail
npm install --no-save --no-package-lock --prefix .local/node24 node@24
NODE="$PWD/.local/node24/node_modules/node/bin/node"
"$NODE" --version
PATH="$(dirname "$NODE"):$PATH" npm exec --yes --package=pnpm@11.25.0 -- sh -c 'CI=true pnpm install --frozen-lockfile --store-dir .local/share/pnpm/store'
