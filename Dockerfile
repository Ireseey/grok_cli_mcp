# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.json ./
COPY src ./src
RUN npm ci && npm run build

FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash \
    bubblewrap \
    ca-certificates \
    curl \
    git \
    zstd \
  && rm -rf /var/lib/apt/lists/*

# Unified Grok Build, the same CLI the TUI uses (footer "Grok 4.7 (high)").
# Do not use https://x.ai/cli/install.sh here: that legacy CLI's `grok models`
# catalog is only grok-4.6 and grok-4.5, even after a grok.com login.
# https://x.ai/cli/unified/install.sh
# The installer symlinks ~/.grok/bin/grok -> downloads/agent-host-*. Copy the
# file out, then delete ~/.grok so the image does not ship that ~310MB binary twice.
# A bind mount of /root/.grok (auth, sessions) must not hide /usr/local/bin/grok.
ARG GROK_CLI_VERSION=
RUN set -eu; \
    if [ -n "${GROK_CLI_VERSION}" ]; then \
      curl -fsSL https://x.ai/cli/unified/install.sh | bash -s -- "${GROK_CLI_VERSION}"; \
    else \
      curl -fsSL https://x.ai/cli/unified/install.sh | bash; \
    fi; \
    src="$(readlink -f /root/.grok/bin/grok 2>/dev/null || true)"; \
    if [ -z "$src" ] || [ ! -f "$src" ]; then src="$(readlink -f "$(command -v grok)")"; fi; \
    cp -L "$src" /usr/local/bin/grok; \
    chmod 755 /usr/local/bin/grok; \
    rm -rf /root/.grok; \
    rm -f /root/.local/bin/grok /root/.local/bin/agent /root/.local/bin/agent-host /root/.local/bin/gork; \
    grok --version

# Stable CLI (https://x.ai/cli/install.sh). Same generation as host grok 1.0.106.
# Bills the grok.com SuperGrok pool via the https://auth.x.ai:: login.
# Do not run `grok update --channel unified` here. That replaces this binary
# with the 2.x TUI (Cursor's harness). Docs keep the files and do not move
# the SuperGrok meter; sign-in does not change the plan; unify cancels it.
# Do not run the installer: it symlinks over /usr/local/bin/grok. Download beside it.
# The public path /usr/local/bin/grok-legacy is a wrapper. The binary is grok-legacy.bin.
RUN set -eu; \
    ver="$(curl -fsSL https://x.ai/cli/stable | tr -d '[:space:]')"; \
    case "$(uname -m)" in \
      x86_64|amd64) platform="linux-x86_64" ;; \
      aarch64|arm64) platform="linux-aarch64" ;; \
      *) echo "unsupported arch $(uname -m)" >&2; exit 1 ;; \
    esac; \
    curl -fsSL -o /usr/local/bin/grok-legacy.bin "https://x.ai/cli/grok-${ver}-${platform}"; \
    chmod 755 /usr/local/bin/grok-legacy.bin; \
    test -x /usr/local/bin/grok; \
    /usr/local/bin/grok-legacy.bin --version

# Debian comments this out, so getaddrinfo tries AAAA first. A blackholed AAAA
# is reqwest "Connect: operation timed out" and it never reaches the A record.
# --net=host shares routes, not this file. The host grok can prefer IPv4 while
# the container still sits on IPv6.
RUN printf '\n# grok-cli-mcp: prefer IPv4\nprecedence ::ffff:0:0/96  100\n' >> /etc/gai.conf

ENV PATH="/usr/local/bin:${PATH}" \
    HOME=/root \
    GROK_HOME=/root/.grok \
    GROK_BINARY=/usr/local/bin/grok \
    GROK_LEGACY_BINARY=/usr/local/bin/grok-legacy \
    GROK_MCP_CLI=unified \
    GROK_MCP_DEFAULT_MODEL=grok-4.7 \
    GROK_MCP_DEFAULT_EFFORT=high \
    GROK_MCP_PERMISSION_CEILING=default \
    GROK_MCP_TRANSPORT=stdio \
    GROK_MCP_HOST=0.0.0.0 \
    GROK_MCP_PORT=8080 \
    XDG_CONFIG_HOME=/root/.grok/xdg \
    GROK_LEADER_SOCKET=/tmp/grok-mcp-leader.sock \
    NO_OPEN_BROWSER=1

# Do not set XAI_API_KEY here. An empty value overrides the mounted ~/.grok login.
# Unified 2.x whoami reads the cursor::session key in $GROK_HOME/auth.json.
# XDG_CONFIG_HOME stays under that mount for builds that still write
# $XDG_CONFIG_HOME/cursor/auth.json. docker exec does not re-run the entrypoint,
# so GROK_LEADER_SOCKET must be image ENV: otherwise whoami attaches to the
# host's ~/.grok/leader.sock from the mount and sits there.
# NO_OPEN_BROWSER makes login print a URL instead of calling xdg-open.
# Pass a real key only when you are not using `grok login` on the host:
#   docker run -e XAI_API_KEY=xai-... ...
# Preferred: -v "$HOME/.grok:/root/.grok"

WORKDIR /opt/grok-cli-mcp
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /src/dist ./dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
COPY scripts/legacy-auth-net.sh /usr/local/bin/legacy-auth-net.sh
COPY scripts/grok-legacy-wrapper.sh /usr/local/bin/grok-legacy
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh /usr/local/bin/legacy-auth-net.sh /usr/local/bin/grok-legacy

WORKDIR /workspace
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

