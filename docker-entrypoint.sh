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
mkdir -p "$grok_home/xdg/cursor"
if [ -z "${XDG_CONFIG_HOME:-}" ]; then
  export XDG_CONFIG_HOME="$grok_home/xdg"
fi
# docker exec does not re-run this script, so the image ENV must also set
# XDG_CONFIG_HOME. These links cover a binary that ignores XDG and writes
# ~/.config/cursor or ~/.cursor instead. Do not replace a real directory.
home_dir="${HOME:-/root}"
if [ ! -e "$home_dir/.config/cursor" ]; then
  mkdir -p "$home_dir/.config"
  ln -s "$grok_home/xdg/cursor" "$home_dir/.config/cursor"
fi
if [ ! -e "$home_dir/.cursor" ]; then
  ln -s "$grok_home/xdg/cursor" "$home_dir/.cursor"
fi
if [ -z "${GROK_LEADER_SOCKET:-}" ]; then
  # docker exec inherits image ENV, not this export, so the Dockerfile sets the
  # same path. A mounted ~/.grok/leader.sock belongs to the host CLI.
  export GROK_LEADER_SOCKET=/tmp/grok-mcp-leader.sock
fi

# Stock Docker cannot clone a new user/mount namespace. Probe once so read-only
# calls can skip --sandbox instead of dying in bwrap. Do not override an explicit value.
if [ -z "${GROK_MCP_BWRAP_NAMESPACES:-}" ]; then
  if timeout 3 bwrap --die-with-parent --unshare-user --unshare-pid --ro-bind / / true >/dev/null 2>&1 \
    || timeout 3 bwrap --die-with-parent --unshare-pid --ro-bind / / true >/dev/null 2>&1; then
    export GROK_MCP_BWRAP_NAMESPACES=1
  else
    export GROK_MCP_BWRAP_NAMESPACES=0
  fi
fi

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
cursor=no
if [ -f "$grok_home/auth.json" ] && grep -q '"cursor::session"' "$grok_home/auth.json"; then
  cursor=session
elif [ -f "$XDG_CONFIG_HOME/cursor/auth.json" ] || [ -f "$home_dir/.config/cursor/auth.json" ] || [ -f "$home_dir/.cursor/auth.json" ]; then
  cursor=file
fi
echo "grok-cli-mcp: HOME=$home_dir GROK_HOME=$grok_home auth.json=$auth cursorAuth=$cursor XDG_CONFIG_HOME=$XDG_CONFIG_HOME XAI_API_KEY=$key bwrapNamespaces=$GROK_MCP_BWRAP_NAMESPACES leaderSocket=$GROK_LEADER_SOCKET cli=${GROK_MCP_CLI:-unified}" >&2
case "${GROK_MCP_CLI:-unified}" in
  legacy|supergrok|stable)
    if [ -x /usr/local/bin/legacy-auth-net.sh ]; then
      /usr/local/bin/legacy-auth-net.sh || echo "grok-cli-mcp: legacy auth preflight failed; continuing" >&2
    fi
    if [ ! -f "$grok_home/auth.json" ] || ! grep -q 'https://auth.x.ai::' "$grok_home/auth.json"; then
      echo "grok-cli-mcp: legacy mode bills SuperGrok. Login with /usr/local/bin/grok-legacy --leader-socket \$GROK_LEADER_SOCKET login --device-auth" >&2
      echo "grok-cli-mcp: if that POST to https://auth.x.ai/oauth2/device/code times out, do not add HTTPS_PROXY and do not use 172.17.0.1. On --net=host the loopback login is: /usr/local/bin/grok-legacy --leader-socket \$GROK_LEADER_SOCKET login --oauth" >&2
      echo "grok-cli-mcp: do not run grok update --channel unified on grok-legacy. That swaps in the 2.x TUI and does not move SuperGrok billing. Do not replace /usr/local/bin/grok." >&2
    fi
    ;;
esac
if [ "$auth" = "no" ] && [ "$cursor" = "no" ] && [ "$key" = "unset" ]; then
  echo "grok-cli-mcp: no login file at $grok_home/auth.json or $XDG_CONFIG_HOME/cursor/auth.json." >&2
  echo "grok-cli-mcp: mount the host directory from \`grok login\`: -v \"\$HOME/.grok:/root/.grok\"" >&2
  echo "grok-cli-mcp: public grok 1.0.x login is not enough for unified 2.x. Inside the container run: grok --no-leader login --device-auth" >&2
  echo "grok-cli-mcp: do not pass -e XAI_API_KEY unless the value is a real, non-empty key." >&2
fi
if [ "$GROK_MCP_BWRAP_NAMESPACES" = "0" ]; then
  echo "grok-cli-mcp: bwrap cannot create a namespace in this container. read-only keeps dontAsk and does not pass --sandbox. Existing docker run flags stay as they are." >&2
fi

if [ -n "${BRIDGE_API_KEY+x}" ]; then
  pool_key=$(printf '%s' "$BRIDGE_API_KEY" | tr -d '[:space:]')
  if [ -z "$pool_key" ]; then
    unset BRIDGE_API_KEY
    echo "grok-cli-mcp: ignored empty BRIDGE_API_KEY" >&2
  fi
fi

if [ -n "${BRIDGE_ADMIN_KEY+x}" ]; then
  bridge_key=$(printf '%s' "$BRIDGE_ADMIN_KEY" | tr -d '[:space:]')
  if [ -z "$bridge_key" ]; then
    unset BRIDGE_ADMIN_KEY
    echo "grok-cli-mcp: ignored empty BRIDGE_ADMIN_KEY; /ui stays off" >&2
  else
    echo "grok-cli-mcp: ui on /ui (BRIDGE_ADMIN_KEY)" >&2
  fi
fi

if [ -n "${BRIDGE_API_KEY:-}" ]; then
  echo "grok-cli-mcp: pool key on /v1/chat/completions /v1/responses /v1/models" >&2
elif [ -n "${BRIDGE_ADMIN_KEY:-}" ]; then
  echo "grok-cli-mcp: BRIDGE_API_KEY unset; /v1 still accepts BRIDGE_ADMIN_KEY" >&2
fi

exec node /opt/grok-cli-mcp/dist/index.js "$@"
