#!/bin/sh
# Container entrypoint.
# Prefer the mounted host login directory (/root/.grok). A blank XAI_API_KEY
# is still "set" and makes the CLI choose API-key auth over that session,
# which surfaces as "You are not authenticated".
set -eu

if [ -n "${XAI_API_KEY+x}" ]; then
  trimmed=$(printf '%s' "$XAI_API_KEY" | tr -d '[:space:]')
  if [ -z "$trimmed" ]; then
    unset XAI_API_KEY
    echo "grok-cli-mcp: ignored empty XAI_API_KEY so it does not override /root/.grok" >&2
  fi
fi

export HOME="${HOME:-/root}"

if [ -z "${GROK_HOME:-}" ] || [ ! -d "${GROK_HOME}" ]; then
  if [ -d /root/.grok ]; then
    if [ -n "${GROK_HOME:-}" ] && [ "$GROK_HOME" != /root/.grok ]; then
      echo "grok-cli-mcp: GROK_HOME=${GROK_HOME} is missing inside the container; using /root/.grok" >&2
    fi
    export GROK_HOME=/root/.grok
  fi
fi

grok_home="${GROK_HOME:-/root/.grok}"
if [ -f "$grok_home/auth.json" ]; then
  auth=yes
else
  auth=no
fi
if [ -n "${XAI_API_KEY:-}" ]; then
  key=set
else
  key=unset
fi
echo "grok-cli-mcp: HOME=$HOME GROK_HOME=$grok_home auth.json=$auth XAI_API_KEY=$key" >&2
if [ "$auth" = "no" ] && [ "$key" = "unset" ]; then
  echo "grok-cli-mcp: no login file at $grok_home/auth.json." >&2
  echo "grok-cli-mcp: mount the host directory from \`grok login\`: -v \"\$HOME/.grok:/root/.grok\"" >&2
  echo "grok-cli-mcp: do not pass -e XAI_API_KEY unless the value is a real, non-empty key." >&2
fi

exec node /opt/grok-cli-mcp/dist/index.js "$@"
