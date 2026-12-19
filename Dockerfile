# ---- Build base stage (build tools only - never inherited by production) ----
FROM node:24-alpine AS build-base

WORKDIR /app

ENV npm_config_loglevel=warn \
    npm_config_progress=false

# Shared build dependencies (used by deps and builder stages)
# py3-setuptools provides distutils replacement for Python 3.12+
RUN apk add --no-cache \
    python3 py3-setuptools make g++ sqlite-dev linux-headers binutils

# ---- Dependencies stage ----
FROM build-base AS deps

WORKDIR /app


# Copy package files
COPY package*.json ./

# Install production dependencies only - using cache mount
# Set PYTHON env var for node-gyp to find Python
# Add retry logic and longer timeouts for network issues
# --omit=optional skips native binaries and heavy extras for a smaller image
RUN --mount=type=cache,target=/root/.npm \
    npm config set fetch-retries 5 && \
    npm config set fetch-retry-mintimeout 20000 && \
    npm config set fetch-retry-maxtimeout 120000 && \
    PYTHON=python3 npm ci --omit=dev --legacy-peer-deps && \
    npm dedupe --omit=dev
RUN find node_modules -type d \( \
        -name test -o \
        -name tests -o \
        -name docs -o \
        -name example -o \
        -name examples \) \
        -prune -exec rm -rf {} + 2>/dev/null || true && \
    find node_modules -type f \( \
        -name "*.md" -o \
        -name "README*" -o \
        -name "*.ts" ! -name "*.d.ts" \) \
        -delete 2>/dev/null || true && \
    find node_modules -type f -name "*.node" -exec strip --strip-unneeded {} + 2>/dev/null || true

# ---- Build stage ----
FROM build-base AS builder

WORKDIR /app


# Copy package files
COPY package*.json tsconfig.json tsconfig.build.json ./

# Install all deps (including dev) - using cache mount for faster builds
# Set PYTHON env var for node-gyp to find Python
# Add retry logic and longer timeouts for network issues
RUN --mount=type=cache,target=/root/.npm \
    npm config set fetch-retries 5 && \
    npm config set fetch-retry-mintimeout 20000 && \
    npm config set fetch-retry-maxtimeout 120000 && \
    PYTHON=python3 npm ci --legacy-peer-deps

# Copy source code and shared config
COPY src ./src
# Build TypeScript using build-specific config
RUN npx tsc --project tsconfig.build.json && \
    npm run copy:db-assets && \
    find dist -name "*.map" -delete && \
    npm prune --omit=dev


# ---- Native modules (Rust) build stage ----
FROM node:24-alpine AS rust-builder

RUN apk add --no-cache curl gcc musl-dev openssl-dev openssl-libs-static perl make binutils

# Install Rust via rustup (minimal profile, stable)
RUN curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | \
    sh -s -- -y --default-toolchain stable --profile minimal
ENV PATH="/root/.cargo/bin:${PATH}"

# -- Cargo workspace context (shared by all Rust addon builds) --
# Copy workspace root, shared crate, and ALL member Cargo.toml files so cargo
# can resolve the workspace before any single member is built.
COPY modules/Cargo.toml /app/modules/Cargo.toml
COPY modules/ipc/core /app/modules/ipc/core
COPY modules/publish/core /app/modules/publish/core
COPY modules/ipc/Cargo.toml /app/modules/ipc/Cargo.toml
COPY modules/adapters/opcua/Cargo.toml /app/modules/adapters/opcua/Cargo.toml
COPY modules/publish/Cargo.toml /app/modules/publish/Cargo.toml
COPY modules/publish/mqtt/Cargo.toml /app/modules/publish/mqtt/Cargo.toml
COPY modules/anomaly/Cargo.toml /app/modules/anomaly/Cargo.toml
RUN mkdir -p /app/modules/ipc/src /app/modules/adapters/opcua/src /app/modules/publish/src /app/modules/publish/mqtt/src /app/modules/anomaly/src && \
    touch /app/modules/ipc/src/lib.rs /app/modules/adapters/opcua/src/lib.rs /app/modules/publish/src/lib.rs /app/modules/publish/mqtt/src/lib.rs /app/modules/anomaly/src/lib.rs

# -- Build ipc addon --
WORKDIR /app/modules/ipc

COPY modules/ipc/Cargo.toml modules/ipc/build.rs ./
COPY modules/ipc/src ./src
COPY modules/ipc/package*.json ./
RUN --mount=type=cache,target=/root/.cargo/registry \
    --mount=type=cache,target=/app/modules/target \
    npm ci && \
    npm run build && \
    test -s ipc.node && strip --strip-unneeded ipc.node && \
    node -e "require('./ipc.node')"

# -- Build opcua addon --
WORKDIR /app/modules/adapters/opcua

COPY modules/adapters/opcua/Cargo.toml modules/adapters/opcua/build.rs ./
COPY modules/adapters/opcua/src ./src
COPY modules/adapters/opcua/package*.json ./
RUN --mount=type=cache,target=/root/.cargo/registry \
    --mount=type=cache,target=/app/modules/target \
    OPENSSL_STATIC=1 npm ci && \
    OPENSSL_STATIC=1 npm run build && \
    test -s opcua.node && strip --strip-unneeded opcua.node && \
    node -e "require('./opcua.node')"

# -- Build publish addon --
WORKDIR /app/modules/publish

COPY modules/publish/Cargo.toml modules/publish/build.rs ./
COPY modules/publish/src ./src
COPY modules/publish/package*.json ./
RUN --mount=type=cache,target=/root/.cargo/registry \
    --mount=type=cache,target=/app/modules/target \
    find src -name '*.rs' -exec touch {} + && \
    npm ci && \
    npm run build && \
    test -s publish.node && strip --strip-unneeded publish.node && \
    node -e "require('./publish.node')"

# -- Build mqtt-publish addon (Rust MQTT engine) --
WORKDIR /app/modules/publish/mqtt

COPY modules/publish/mqtt/Cargo.toml modules/publish/mqtt/build.rs ./
COPY modules/publish/mqtt/src ./src
COPY modules/publish/mqtt/package*.json ./
RUN --mount=type=cache,target=/root/.cargo/registry \
    --mount=type=cache,target=/app/modules/target \
    find src -name '*.rs' -exec touch {} + && \
    npm ci && \
    npm run build && \
    test -s mqtt-publish.node && strip --strip-unneeded mqtt-publish.node && \
    node -e "require('./mqtt-publish.node')"

# -- Build runtime-bridge addon (full Rust publish pipeline) --
WORKDIR /app/modules/runtime-bridge

COPY runtime/Cargo.toml runtime/Cargo.lock /app/runtime/
COPY runtime/crates /app/runtime/crates
COPY modules/runtime-bridge/package*.json ./
RUN --mount=type=cache,target=/root/.cargo/registry \
    --mount=type=cache,target=/app/runtime/target \
    npm ci && \
    OPENSSL_STATIC=1 npm run build && \
    test -s runtime-bridge.node && strip --strip-unneeded runtime-bridge.node && \
    node -e "require('./runtime-bridge.node')"

# -- Build anomaly addon --
WORKDIR /app/modules/anomaly

COPY modules/anomaly/Cargo.toml modules/anomaly/build.rs ./
COPY modules/anomaly/src ./src
COPY modules/anomaly/package*.json ./
RUN --mount=type=cache,target=/root/.cargo/registry \
    --mount=type=cache,target=/app/modules/target \
    npm ci && \
    npm run build && \
    test -s anomaly.node && strip --strip-unneeded anomaly.node && \
    node -e "require('./anomaly.node')"

# ---- Admin panel build stage ----
FROM node:24-alpine AS admin-builder

WORKDIR /app

COPY admin/package*.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci

COPY admin ./
RUN npx vite build

# ---- CLI (iotctl) build stage ----
FROM node:24-alpine AS cli-builder

WORKDIR /app

COPY cli/package*.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --prefer-offline --no-audit

COPY cli/tsconfig*.json ./
COPY cli/src ./src
RUN npm run build && npm prune --omit=dev

# ---- Production stage ------
FROM node:24-alpine AS production

WORKDIR /app

# Install runtime dependencies and tini in single layer
# apk upgrade ensures patched versions of base packages (e.g. libcrypto3/libssl3).
# APK_CACHE_BUST forces this layer to re-run even when the registry buildcache
# would otherwise reuse it — without this, CI can keep shipping OS packages
# with known CVEs indefinitely even after Alpine publishes a fix upstream.
ARG APK_CACHE_BUST=1
RUN echo "apk cache bust: ${APK_CACHE_BUST}" && \
    apk upgrade --no-cache && \
    apk add --no-cache \
    sqlite-libs \
    iptables \
    curl \
    jq \
    procps \
    tini \
    ca-certificates && \
    rm -rf /var/cache/apk/*



# Create non-root user and group with explicit UID/GID for K8s compatibility
# Remove existing node user/group if present, then create agentuser with UID/GID 1000
RUN (deluser node || true) && \
    (delgroup node || true) && \
    addgroup -g 1000 agentgroup && \
    adduser -u 1000 -G agentgroup -s /bin/sh -D agentuser && \
    mkdir -p /app/data/vpn && \
    chown agentuser:agentgroup /app/data && \
    chown agentuser:agentgroup /app/data/vpn
   

# Copy package files (contains version info)
COPY --chown=agentuser:agentgroup package*.json ./

# Copy production dependencies from builder stage (pruned via npm prune --omit=dev)
COPY --from=builder --chown=agentuser:agentgroup /app/node_modules ./node_modules

# Copy built application from builder stage
COPY --from=builder --chown=agentuser:agentgroup /app/dist ./dist

# Copy built admin panel from admin-builder stage
COPY --from=admin-builder --chown=agentuser:agentgroup /app/dist ./admin/dist

# Copy IPC addon (Rust)
COPY --from=rust-builder --chown=agentuser:agentgroup /app/modules/ipc/ipc.node ./modules/ipc/ipc.node

# Copy OPC UA subscriber addon (Rust) — optional, activated by OPCUA_ENGINE=rust
COPY --from=rust-builder --chown=agentuser:agentgroup /app/modules/adapters/opcua/opcua.node ./modules/adapters/opcua/opcua.node

# Copy publish formatter addon (Rust), with Node.js fallback for local development
COPY --from=rust-builder --chown=agentuser:agentgroup /app/modules/publish/publish.node ./modules/publish/publish.node

# Copy MQTT publish engine addon (Rust), with mqtt.js fallback
COPY --from=rust-builder --chown=agentuser:agentgroup /app/modules/publish/mqtt/mqtt-publish.node ./modules/publish/mqtt/mqtt-publish.node

# Copy anomaly detection engine addon (Rust), with JS fallback
COPY --from=rust-builder --chown=agentuser:agentgroup /app/modules/anomaly/anomaly.node ./modules/anomaly/anomaly.node

# Copy runtime bridge addon (Rust full publish pipeline), activated by RUNTIME_ENGINE=rust
COPY --from=rust-builder --chown=agentuser:agentgroup /app/modules/runtime-bridge/runtime-bridge.node ./modules/runtime-bridge/runtime-bridge.node

# Copy update scripts and entrypoint
COPY bin/*.sh /app/bin/
COPY docker-entrypoint.sh /app/docker-entrypoint.sh

# Set permissions on scripts and entrypoint
RUN chmod +x /app/bin/*.sh && \
    chmod +x /app/docker-entrypoint.sh

# Install iotctl (CLI) — reachable via the admin UI's remote shell (Pro) or a
# plain `docker exec`. Same launcher pattern as cli-install.sh: a wrapper
# script rather than a symlink, since a symlinked JS entry point breaks
# relative requires (Node resolves them from the symlink's location).
COPY --from=cli-builder --chown=agentuser:agentgroup /app/dist /opt/iotistic/cli/dist
COPY --from=cli-builder --chown=agentuser:agentgroup /app/node_modules /opt/iotistic/cli/node_modules
COPY --from=cli-builder --chown=agentuser:agentgroup /app/package.json /opt/iotistic/cli/package.json
RUN chmod +x /opt/iotistic/cli/dist/iotctl.js && \
    printf '#!/bin/sh\nexec node /opt/iotistic/cli/dist/iotctl.js "$@"\n' > /usr/local/bin/iotctl && \
    chmod +x /usr/local/bin/iotctl

# Remove npm/npx from runtime image to reduce attack surface and npm-bundled CVEs.
RUN rm -rf /usr/local/lib/node_modules/npm && \
    rm -f /usr/local/bin/npm /usr/local/bin/npx

ARG BUILD_ID=""
ENV BUILD_ID=${BUILD_ID}

# Data volume for persistent storage
VOLUME ["/app/data"]

# Container currently runs as root by default.
# Switch to non-root only after validating required runtime capabilities.
# USER agentuser

# Expose device API port
EXPOSE 48484

# Health check for device API — respects DEVICE_API_PORT so deployments that
# override the default (e.g. docker-compose.agents.yml sets 48481) don't get
# marked unhealthy while actually running fine on their configured port.
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:${DEVICE_API_PORT:-48484}/ping || exit 1

# Use tini as init process for proper signal handling
ENTRYPOINT ["/sbin/tini", "--", "/app/docker-entrypoint.sh"]

# Start the agent
CMD ["node", "dist/app.js"]
