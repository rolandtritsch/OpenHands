# syntax=docker/dockerfile:1.7

# ═══════════════════════════════════════════════════════════════════════════════
# agent-canvas Docker images
#
# Two independently buildable final targets share the frontend-build and
# config-gen stages below:
#
#   backend-final   — Agent Server (upstream SDK image) + Automation + the
#                      AoC-solver toolchain (git/gh/JDK/sbt), fronted by a
#                      trimmed proxy (scripts/backend-proxy.mjs) on the
#                      published port. No static frontend is served from this
#                      image; it only carries the @openhands/extensions
#                      package (the public skills catalog agent-server reads).
#   frontend-final   — the static agent-canvas frontend build, served by
#                      scripts/static-server.mjs. No Python/JDK/sbt, no
#                      backend proxy routes — pure static files + SPA
#                      fallback. Each backend is registered at runtime through
#                      Settings → Add a backend (see docs/SELF_HOSTING.md).
#
# Select which to build with `docker build --target backend-final` or
# `--target frontend-final` (scripts/docker-build.mjs wraps this).
# ═══════════════════════════════════════════════════════════════════════════════

# ── Build args ────────────────────────────────────────────────────────────────
# No hardcoded defaults — values are derived from config/defaults.json.
# CI passes these via --build-arg; for local builds use:
#   node scripts/docker-build.mjs                      (recommended, reads JSON for you)
#   docker build --target backend-final \
#     --build-arg AGENT_SERVER_IMAGE=... --build-arg AUTOMATION_VERSION=... -f docker/Dockerfile .
ARG AGENT_SERVER_IMAGE
ARG AGENT_SERVER_VERSION
ARG AUTOMATION_VERSION

# ── Stage 1: Build frontend ──────────────────────────────────────────────────
# Shared by both final targets: backend-final only needs the
# @openhands/extensions package out of it, frontend-final needs the built
# static bundle and the static-server's runtime node_modules.
FROM node:24.22.1-slim AS frontend-build

WORKDIR /build

# Cache-friendly: package files first
COPY package.json package-lock.json ./
RUN npm ci

# Copy everything needed for the build
COPY . .

# Build the static frontend.
# VITE_POSTHOG_API_KEY is a public client key baked into the bundle. CI passes
# production for tagged releases and staging for PR/main images.
# VITE_BASE_PATH is baked into React Router/Vite so the Docker image serves
# Canvas under the Cloud subpath instead of a dedicated hostname.
# VITE_WORKING_DIR is the base directory for per-conversation working dirs. It
# must be absolute and inside a volume so they outlive the container (#18960).
ARG VITE_POSTHOG_API_KEY=""
ARG VITE_POSTHOG_SURVEY_ID=""
ARG VITE_BASE_PATH="/canvas"
ARG VITE_WORKING_DIR="/home/openhands/.openhands/agent-canvas/workspaces"
ENV VITE_POSTHOG_API_KEY=${VITE_POSTHOG_API_KEY}
ENV VITE_POSTHOG_SURVEY_ID=${VITE_POSTHOG_SURVEY_ID}
ENV VITE_BASE_PATH=${VITE_BASE_PATH}
ENV VITE_WORKING_DIR=${VITE_WORKING_DIR}
RUN npm run build

# ── Stage 1b: Generate shell-sourceable defaults from config/defaults.json ──
# This avoids needing jq/python at container runtime to parse the JSON.
# Shared by both final targets (backend-final reads the agent-server/
# automation/vscode settings, frontend-final reads the canvas base path).
FROM node:24.22.1-slim AS config-gen
COPY config/defaults.json /tmp/
RUN node -e " \
  const c = JSON.parse(require('fs').readFileSync('/tmp/defaults.json','utf-8')); \
  const lines = [ \
    'CONFIG_AGENT_SERVER_PORT=' + c.ports.agentServer, \
    'CONFIG_AUTOMATION_PORT=' + c.ports.automation, \
    'CONFIG_PROXY_PORT=' + c.ports.proxy, \
    'CONFIG_VSCODE_PORT=' + c.ports.vscode, \
    'CONFIG_STATE_SUBDIR=' + c.paths.stateSubdir, \
    'CONFIG_CONVERSATIONS=' + c.paths.conversations, \
    'CONFIG_BASH_EVENTS=' + c.paths.bashEvents, \
    'CONFIG_AUTOMATION_DB=' + c.paths.automationDb, \
    'CONFIG_CANVAS_BASE_PATH=' + c.paths.canvasBasePath, \
    'CONFIG_VSCODE_BASE_PATH=' + c.paths.vscodeBasePath, \
    'CONFIG_POSTHOG_API_KEY=' + c.telemetry.posthogApiKey, \
    'CONFIG_POSTHOG_HOST=' + c.telemetry.posthogHost, \
  ]; \
  require('fs').writeFileSync('/tmp/defaults.env', lines.join('\n') + '\n'); \
"

# ── Stage 2a: Backend image (Agent Server + Automation + AoC toolchain) ─────
FROM ${AGENT_SERVER_IMAGE} AS backend-final

ARG AUTOMATION_VERSION
ARG AGENT_SERVER_VERSION
ARG AGENT_SERVER_SDK_GIT_REF=""
ARG OPENHANDS_BUILD_GIT_SHA=unknown
ARG OPENHANDS_BUILD_GIT_REF=unknown

ARG AGENT_CANVAS_VERSION=dev
LABEL org.opencontainers.image.title="agent-canvas-backend"
LABEL org.opencontainers.image.description="agent-canvas backend: Agent Server + Automation"
LABEL org.opencontainers.image.source="https://github.com/OpenHands/OpenHands"
LABEL org.opencontainers.image.version="${AGENT_CANVAS_VERSION}"
LABEL org.opencontainers.image.revision="${OPENHANDS_BUILD_GIT_SHA}"

ENV AGENT_CANVAS_BUILD_GIT_SHA=${OPENHANDS_BUILD_GIT_SHA}
ENV AGENT_CANVAS_BUILD_GIT_REF=${OPENHANDS_BUILD_GIT_REF}

USER root

# Refresh inherited packages so the final image includes available security
# fixes. asyncpg publishes wheels for the supported Python and architectures
# and implements the PostgreSQL protocol directly, so no libpq package is needed.
ARG DEBIAN_SNAPSHOT=20261207T000000Z
RUN if command -v apt-get >/dev/null 2>&1; then \
      printf '%s\n' \
        'Types: deb' \
        "URIs: http://snapshot.debian.org/archive/debian/${DEBIAN_SNAPSHOT}/" \
        'Suites: trixie' \
        'Components: main' \
        'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
        'Check-Valid-Until: no' \
        '' \
        'Types: deb' \
        "URIs: http://snapshot.debian.org/archive/debian-security/${DEBIAN_SNAPSHOT}/" \
        'Suites: trixie-security' \
        'Components: main' \
        'Signed-By: /usr/share/keyrings/debian-archive-keyring.gpg' \
        'Check-Valid-Until: no' \
        > /etc/apt/sources.list.d/debian.sources && \
      apt-get update && \
      apt-get upgrade -y --no-install-recommends && \
      rm -rf /var/lib/apt/lists/*; \
    fi

# Install automation server and the tool models its SDK clients deserialize.
# Match openhands-tools to the SDK already provided by the agent-server image,
# just as the local Canvas launcher does. Pin openhands-agent-server too: it
# arrives via openhands-workspace, and left unpinned the resolver downgraded it
# to dodge an openai conflict (#17531). filelock 4.2.9 is the first patched
# release; require at least that and let the SDK raise the floor (1.65 needs
# >=4.2.12, 1.66 needs >=4.3.1). An exact pin makes every SDK bump unresolvable.
RUN uv pip install --system --no-cache "openhands-automation==${AUTOMATION_VERSION}" "openhands-tools==${AGENT_SERVER_VERSION}" "openhands-agent-server==${AGENT_SERVER_VERSION}" "filelock>=4.2.9" \
    || pip install --no-cache-dir "openhands-automation==${AUTOMATION_VERSION}" "openhands-tools==${AGENT_SERVER_VERSION}" "openhands-agent-server==${AGENT_SERVER_VERSION}" "filelock>=4.2.9"

RUN if [ -n "${AGENT_SERVER_SDK_GIT_REF}" ]; then \
      BASE_GIT_URL="git+https://github.com/OpenHands/software-agent-sdk@${AGENT_SERVER_SDK_GIT_REF}" && \
      uv pip install --system --no-cache --force-reinstall \
        "${BASE_GIT_URL}#subdirectory=openhands-sdk" \
        "${BASE_GIT_URL}#subdirectory=openhands-tools" \
        "${BASE_GIT_URL}#subdirectory=openhands-workspace" \
        "filelock>=4.2.9"; \
    fi

# ── AoC-solver toolchain: git, gh, JDK, sbt ─────────────────────────────────
# Extends the shared instance (rather than a separate tools image — see
# oh-aoc-solver-scala's CLAUDE.md for why) so the default TerminalTool can
# build/test/commit Scala solutions and push via `gh auth git-credential`.
# JAVA_HOME lands at the fixed /opt/java path regardless of arch (amd64/arm64
# native builds use different Debian multiarch javac paths) — mirrors the
# JAVA_HOME=/opt/java convention used by pcc-aoc-solver-scala's runtime image.
RUN apt-get update && apt-get install -y --no-install-recommends \
      git gnupg openjdk-21-jdk-headless && \
    curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg \
      -o /usr/share/keyrings/githubcli-archive-keyring.gpg && \
    chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
      > /etc/apt/sources.list.d/github-cli.list && \
    curl -fsSL "https://keyserver.ubuntu.com/pks/lookup?op=get&search=0x2EE0EA64E40A89B84B2DF73499E82A75642AC823" \
      | gpg --dearmor -o /usr/share/keyrings/sbt-archive-keyring.gpg && \
    echo "deb [signed-by=/usr/share/keyrings/sbt-archive-keyring.gpg] https://repo.scala-sbt.org/scalasbt/debian all main" \
      > /etc/apt/sources.list.d/sbt.list && \
    apt-get update && apt-get install -y --no-install-recommends gh sbt && \
    ln -s "$(dirname "$(dirname "$(readlink -f "$(command -v javac)")")")" /opt/java && \
    rm -rf /var/lib/apt/lists/*
ENV JAVA_HOME=/opt/java
ENV PATH="${JAVA_HOME}/bin:${PATH}"

# Drop resolver caches inherited from the base image: scanners inspect cached
# wheels and unpacked distributions even when Python no longer uses them. The
# installers above use --no-cache, so this only hides the base image's caches
# in the final filesystem; their bytes stay in the base layers.
RUN rm -rf /root/.cache/uv /root/.cache/pip \
           /home/openhands/.cache/uv /home/openhands/.cache/pip && \
    python -c 'from importlib.metadata import version; from packaging.version import Version; assert Version(version("filelock")) >= Version("4.2.9"), version("filelock")'

# Copy the backend-only proxy and its shared reverse-proxy building blocks.
# proxy-utils.mjs uses httpxy for the actual HTTP/WebSocket proxying.
COPY scripts/backend-proxy.mjs /opt/agent-canvas/backend-proxy.mjs
COPY scripts/proxy-utils.mjs /opt/agent-canvas/proxy-utils.mjs
COPY scripts/bind-host.mjs /opt/agent-canvas/bind-host.mjs
COPY --from=frontend-build /build/node_modules/httpxy /opt/agent-canvas/node_modules/httpxy

# The agent-server reads public skills from the package the frontend bundles
# (EXTENSIONS_PATH in entrypoint-backend.sh) instead of cloning the
# extensions repo. This is needed even without a locally-served UI: it is the
# public skills catalog, not frontend application code.
COPY --from=frontend-build /build/node_modules/@openhands/extensions /opt/agent-canvas/node_modules/@openhands/extensions

# Copy the runtime-services-info builder (entrypoint-backend.sh runs it as a
# CLI to emit the agent's <RUNTIME_SERVICES> block; same builder the dev stack
# uses).
COPY scripts/runtime-services-info.mjs /opt/agent-canvas/runtime-services-info.mjs

# Persisted conversations created before the client_tools migration still
# import canvas_ui_tool by qualname. Keep the compatibility module available;
# new conversations define canvas_ui_control through a JSON client tool.
COPY tools/ /opt/agent-canvas/tools/

# Copy generated defaults.env (from config/defaults.json via config-gen stage)
COPY --from=config-gen /tmp/defaults.env /opt/agent-canvas/defaults.env

# Copy the entrypoint
COPY docker/entrypoint-backend.sh /opt/agent-canvas/entrypoint.sh
RUN chmod +x /opt/agent-canvas/entrypoint.sh

# Pre-create persistence directories with correct ownership so the
# openhands user can write to them even when Docker creates anonymous
# volumes (which default to root).
RUN mkdir -p /home/openhands/.openhands/agent-canvas/conversations \
             /home/openhands/.openhands/agent-canvas/bash_events \
             /home/openhands/.openhands/agent-canvas/workspaces \
             /home/openhands/.openhands/automation \
             /projects && \
    chmod 755 /home/openhands && \
    chown -R openhands:openhands /home/openhands/.openhands /projects

USER openhands

# Persistence volumes:
#   /home/openhands/.openhands — settings, secrets, conversations, automation DB
#   /projects                  — user code the agent can read/edit
# Bind-mount these for data to survive container restarts:
#   docker run -v ~/.openhands:/home/openhands/.openhands -v ~/projects:/projects ...
VOLUME ["/home/openhands/.openhands", "/projects"]

# The entrypoint starts agent-server, automation, and the trimmed ingress
# proxy. Port 8000 is the unified entry point (CORS must be configured via
# OH_ALLOW_CORS_ORIGINS / AUTOMATION_CORS_ORIGINS so a separately-hosted
# frontend origin may call it — see docs/SELF_HOSTING.md).
EXPOSE 8000

ENTRYPOINT ["tini", "--", "/opt/agent-canvas/entrypoint.sh"]

# ── Stage 2b: Frontend image (static agent-canvas build) ───────────────────
FROM node:24.22.1-slim AS frontend-final

ARG OPENHANDS_BUILD_GIT_SHA=unknown
ARG OPENHANDS_BUILD_GIT_REF=unknown
ARG VITE_BASE_PATH="/canvas"
ARG VITE_POSTHOG_API_KEY=""

ARG AGENT_CANVAS_VERSION=dev
LABEL org.opencontainers.image.title="agent-canvas-frontend"
LABEL org.opencontainers.image.description="agent-canvas frontend: static Canvas build served by static-server.mjs"
LABEL org.opencontainers.image.source="https://github.com/OpenHands/OpenHands"
LABEL org.opencontainers.image.version="${AGENT_CANVAS_VERSION}"
LABEL org.opencontainers.image.revision="${OPENHANDS_BUILD_GIT_SHA}"

ENV AGENT_CANVAS_BUILD_GIT_SHA=${OPENHANDS_BUILD_GIT_SHA}
ENV AGENT_CANVAS_BUILD_GIT_REF=${OPENHANDS_BUILD_GIT_REF}
ENV AGENT_CANVAS_BASE_PATH=${VITE_BASE_PATH}
ENV VITE_POSTHOG_API_KEY=${VITE_POSTHOG_API_KEY}

# Copy the frontend build output.
# react-router.config.ts unpacks build/client/ into build/ for non-Vercel builds.
COPY --from=frontend-build /build/build /opt/agent-canvas/frontend

# Copy the static-server and its production runtime deps. No backend proxy
# routes are registered by entrypoint-frontend.sh — this image only ever
# serves static files + SPA fallback; backends are registered at runtime via
# Settings -> Add a backend in the UI itself.
COPY scripts/static-server.mjs /opt/agent-canvas/static-server.mjs
COPY scripts/bind-host.mjs /opt/agent-canvas/bind-host.mjs
COPY scripts/feature-policy.mjs /opt/agent-canvas/feature-policy.mjs
# feature-policy.mjs reads ../config/features.json relative to itself.
COPY config/features.json /opt/config/features.json
COPY scripts/proxy-utils.mjs /opt/agent-canvas/proxy-utils.mjs
# static-server.mjs unconditionally imports the MARS web bridge module graph
# at load time (even when MARS_WEB is unset), so every module below is a hard
# startup dependency, not an optional extra (#18342).
COPY scripts/http-body.mjs /opt/agent-canvas/http-body.mjs
COPY scripts/mars-web-bridge.mjs /opt/agent-canvas/mars-web-bridge.mjs
COPY scripts/mars-tunnel-bridge.mjs /opt/agent-canvas/mars-tunnel-bridge.mjs
COPY scripts/mars-api.mjs /opt/agent-canvas/mars-api.mjs
COPY scripts/mars-credentials.mjs /opt/agent-canvas/mars-credentials.mjs
COPY scripts/mars-secret-store.mjs /opt/agent-canvas/mars-secret-store.mjs
COPY scripts/mars-lock-file.mjs /opt/agent-canvas/mars-lock-file.mjs
COPY scripts/mars-oauth.mjs /opt/agent-canvas/mars-oauth.mjs
COPY scripts/mars-session.mjs /opt/agent-canvas/mars-session.mjs
COPY scripts/mars-guest-front.mjs /opt/agent-canvas/mars-guest-front.mjs
COPY scripts/tunnel-client.mjs /opt/agent-canvas/tunnel-client.mjs
COPY scripts/tunnel-registry.mjs /opt/agent-canvas/tunnel-registry.mjs
COPY --from=frontend-build /build/node_modules/ws /opt/agent-canvas/node_modules/ws
COPY --from=frontend-build /build/node_modules/httpxy /opt/agent-canvas/node_modules/httpxy
COPY --from=frontend-build /build/node_modules/sirv /opt/agent-canvas/node_modules/sirv
COPY --from=frontend-build /build/node_modules/@polka /opt/agent-canvas/node_modules/@polka
COPY --from=frontend-build /build/node_modules/mrmime /opt/agent-canvas/node_modules/mrmime
COPY --from=frontend-build /build/node_modules/totalist /opt/agent-canvas/node_modules/totalist

# Copy generated defaults.env (from config/defaults.json via config-gen stage)
COPY --from=config-gen /tmp/defaults.env /opt/agent-canvas/defaults.env

# Copy the entrypoint
COPY docker/entrypoint-frontend.sh /opt/agent-canvas/entrypoint.sh
RUN chmod +x /opt/agent-canvas/entrypoint.sh

# Stateless: no persistence volume. Every backend a user adds through
# Settings -> Add a backend owns and persists its own state.
EXPOSE 3001

# node:slim does not bundle tini (unlike the agent-server base backend-final
# starts from). entrypoint-frontend.sh execs the static-server as its last
# step, so it replaces the shell as PID 1 and receives signals directly —
# there is no child process tree here for tini's zombie-reaping to matter.
ENTRYPOINT ["/opt/agent-canvas/entrypoint.sh"]
