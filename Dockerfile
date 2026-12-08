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
# The binary is copied out of ~/.grok so a bind mount of /root/.grok (auth,
# sessions) cannot hide it. GROK_BIN_DIR stays the default so the installer
# uses its normal layout.
RUN curl -fsSL https://x.ai/cli/install.sh | bash \
  && cp -L /root/.grok/bin/grok /usr/local/bin/grok \
  && chmod 755 /usr/local/bin/grok \
  && grok --version

ENV PATH="/usr/local/bin:${PATH}" \
    HOME=/root \
    GROK_BINARY=/usr/local/bin/grok \
    GROK_MCP_DEFAULT_MODEL=grok-4.7 \
    GROK_MCP_DEFAULT_EFFORT=high \
    GROK_MCP_PERMISSION_CEILING=default \
    GROK_MCP_TRANSPORT=stdio \
    GROK_MCP_HOST=0.0.0.0 \
    GROK_MCP_PORT=8080

WORKDIR /opt/grok-cli-mcp
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY --from=build /src/dist ./dist

WORKDIR /workspace
ENTRYPOINT ["node", "/opt/grok-cli-mcp/dist/index.js"]
