#!/usr/bin/env bash
# Unit + integration tests, then the compiled entrypoint, then the container.
# Container tests are required when REQUIRE_DOCKER=1 (the publish workflow).
set -euo pipefail
cd "$(dirname "$0")/.."

chmod +x scripts/mock-grok.mjs scripts/test.sh scripts/test-docker.sh scripts/dist-smoke.mjs scripts/docker-smoke.mjs

if [[ ! -d node_modules ]]; then
  npm ci
fi

npm run typecheck
npm test
npm run build
node scripts/dist-smoke.mjs

if ! command -v docker >/dev/null 2>&1; then
  if [[ "${REQUIRE_DOCKER:-0}" == "1" ]]; then
    echo "docker is required but was not found" >&2
    exit 1
  fi
  echo "docker not found; skipped container smoke"
  exit 0
fi

bash scripts/test-docker.sh
