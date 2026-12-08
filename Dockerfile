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

# Official installer: https://x.ai/cli/install.sh
# Current installers symlink /usr/local/bin/grok -> ~/.grok/bin/grok (same file).
# Copy through a temp path so we always leave a distinct binary outside ~/.grok.
# A bind mount of /root/.grok (auth, sessions) must not hide the CLI.
RUN curl -fsSL https://x.ai/cli/install.sh | bash \
  && src="$(readlink -f /root/.grok/bin/grok 2>/dev/null || true)" \
  && if [ -z "$src" ] || [ ! -f "$src" ]; then src="$(readlink -f "$(command -v grok)")"; fi \
  && tmp="$(mktemp)" \
  && cp -L "$src" "$tmp" \
  && chmod 755 "$tmp" \
  && mv -f "$tmp" /usr/local/bin/grok \
  && grok --version

ENV PATH="/usr/local/bin:${PATH}" \
    HOME=/root \
    GROK_HOME=/root/.grok \
    GROK_BINARY=/usr/local/bin/grok \
    GROK_MCP_DEFAULT_MODEL=grok-4.7 \
    GROK_MCP_DEFAULT_EFFORT=high \
    GROK_MCP_PERMISSION_CEILING=default \
    GROK_MCP_TRANSPORT=stdio \
    GROK_MCP_HOST=0.0.0.0 \
    GROK_MCP_PORT=8080

# Do not set XAI_API_KEY here. An empty value overrides the mounted ~/.grok login.
# Pass a real key only when you are not using `grok login` on the host:
#   docker run -e XAI_API_KEY=xai-... ...
# Preferred: -v "$HOME/.grok:/root/.grok"

WORKDIR /opt/grok-cli-mcp
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /src/dist ./dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 755 /usr/local/bin/docker-entrypoint.sh

WORKDIR /workspace
ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

