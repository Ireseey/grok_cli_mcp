#!/bin/sh
# Front for /usr/local/bin/grok-legacy.bin.
# Direct IPv4 and IPv6 to cli-chat-proxy.grok.com time out in this container.
# grok 1.0.106 still accepts -m grok-4.7. When no HTTP proxy is set and
# 127.0.0.1:7890 accepts a connection, export that proxy for this process.
# An existing proxy is left alone. This does not set XAI_API_KEY and does not
# replace /usr/local/bin/grok.
set -eu

bin=${GROK_LEGACY_BIN:-/usr/local/bin/grok-legacy.bin}
proxy=${GROK_LEGACY_HTTP_PROXY:-http://127.0.0.1:7890}

nonempty() {
  t=$(printf '%s' "${1:-}" | tr -d '[:space:]')
  [ -n "$t" ]
}

has_proxy() {
  nonempty "${http_proxy:-}" && return 0
  nonempty "${https_proxy:-}" && return 0
  nonempty "${HTTP_PROXY:-}" && return 0
  nonempty "${HTTPS_PROXY:-}" && return 0
  return 1
}

proxy_up() {
  if [ -n "${GROK_LEGACY_PROXY_UP+x}" ]; then
    [ "$GROK_LEGACY_PROXY_UP" = "1" ]
    return
  fi
  code=$(curl -sS -o /dev/null -w '%{http_code}' --connect-timeout 1 --max-time 2 "$proxy" 2>/dev/null || true)
  [ -n "$code" ] && [ "$code" != "000" ]
}

if ! has_proxy && proxy_up; then
  export http_proxy="$proxy"
  export https_proxy="$proxy"
  export HTTP_PROXY="$proxy"
  export HTTPS_PROXY="$proxy"
  if ! nonempty "${no_proxy:-}" && ! nonempty "${NO_PROXY:-}"; then
    export no_proxy="localhost,127.0.0.1,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12,::1"
    export NO_PROXY="$no_proxy"
  fi
fi

exec "$bin" "$@"
