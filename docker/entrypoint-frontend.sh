#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════════
# agent-canvas frontend entrypoint
#
# Serves the static Canvas build via scripts/static-server.mjs: static files +
# SPA fallback only. No backend process lives in this container and no
# `--route` is registered, so this instance never proxies /api, /sockets, or
# any other backend path — backends are added at runtime through
# Settings → Add a backend in the UI itself (each pointing at its own
# backend-final container's origin; see docs/SELF_HOSTING.md). That also means
# there is nothing here for this entrypoint to wait on or watch: unlike
# entrypoint-backend.sh, there is no companion process whose liveness gates
# the container staying up.
#
# Environment variables:
#   PORT                   – Port to serve on (default: 3001)
#   AGENT_CANVAS_BASE_PATH – Mount path for the SPA (default: /canvas)
#   AGENT_CANVAS_FEATURES / AGENT_CANVAS_FEATURES_FILE
#                           – Optional feature policy; see
#                             scripts/feature-policy.mjs and
#                             docs/SELF_HOSTING.md.
# ═══════════════════════════════════════════════════════════════════════════════
set -uo pipefail

log() { printf '[agent-canvas-frontend] %s\n' "$*"; }

# shellcheck source=/dev/null
if [ -f /opt/agent-canvas/defaults.env ]; then
  # shellcheck disable=SC1091
  . /opt/agent-canvas/defaults.env
fi

PORT="${PORT:-3001}"
AGENT_CANVAS_BASE_PATH="${AGENT_CANVAS_BASE_PATH:-${CONFIG_CANVAS_BASE_PATH:-/canvas}}"

# Binding every interface is required so Docker published ports can reach the
# process: :: (dual-stack), or 0.0.0.0 on kernels without IPv6, where binding
# :: fails with EAFNOSUPPORT.
BIND_HOST="::"
if [ ! -e /proc/net/if_inet6 ]; then
  log "IPv6 is not available; binding to 0.0.0.0."
  BIND_HOST="0.0.0.0"
fi

log "Starting static frontend on port $PORT (base path $AGENT_CANVAS_BASE_PATH)..."

# exec replaces this shell with node, so it becomes PID 1 and receives
# SIGTERM/SIGINT directly from `docker stop` instead of through a shell that
# would otherwise need its own signal forwarding.
exec node /opt/agent-canvas/static-server.mjs \
  --port "$PORT" \
  --host "$BIND_HOST" \
  --dir /opt/agent-canvas/frontend \
  --base-path "$AGENT_CANVAS_BASE_PATH"
