#!/usr/bin/env bash
# Build the image and prove the MCP server inside it talks to grok correctly.
set -euo pipefail
cd "$(dirname "$0")/.."

image="${GROK_MCP_TEST_IMAGE:-grok-cli-mcp:test}"

docker build -t "$image" .
docker run --rm --entrypoint /usr/local/bin/grok "$image" --version
GROK_MCP_TEST_IMAGE="$image" node scripts/docker-smoke.mjs
