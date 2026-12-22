#!/usr/bin/env bash
# Start a frontend-final image (static agent-canvas build, no backend) with
# no mounts and fail unless the SPA is served under its base path and the
# container is still up after a stability window.
#
# There is no backend in this image and no /health endpoint — static-server
# only ever serves static files + SPA fallback under AGENT_CANVAS_BASE_PATH;
# every backend route is registered at runtime via Settings -> Add a backend
# (see docs/SELF_HOSTING.md). A unit test cannot catch a module that exists in
# scripts/ but was never copied into the image (#18342): the entrypoint dies
# on startup and takes the whole container down with it.
#
# Usage: docker/smoke-test-frontend.sh <image> [host-port]
# Set SMOKE_CANVAS_BASE_PATH (e.g. /canvas) to pick the mount path to probe
# (default /canvas). The in-browser render check needs `playwright` on
# NODE_PATH and Chromium installed.
set -euo pipefail

IMAGE="${1:?usage: docker/smoke-test-frontend.sh <image> [host-port]}"
PORT="${2:-3001}"
BASE_PATH="${SMOKE_CANVAS_BASE_PATH:-/canvas}"
READY_TIMEOUT="${SMOKE_READY_TIMEOUT:-120}"
STABLE_SECONDS="${SMOKE_STABLE_SECONDS:-30}"
NAME="agent-canvas-frontend-smoke-$$"
READY_URL="http://127.0.0.1:${PORT}${BASE_PATH}"

cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "--- last 60 lines of container logs ---"
    docker logs --tail 60 "$NAME" 2>&1 || true
  fi
  docker rm -f "$NAME" >/dev/null 2>&1 || true
}
trap cleanup EXIT

fail() {
  echo "::error::Smoke test failed for ${IMAGE}: $*"
  exit 1
}

running() {
  [ "$(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null)" = "true" ]
}

docker run -d --name "$NAME" -p "127.0.0.1:${PORT}:3001" "$IMAGE" >/dev/null
echo "Started ${IMAGE}; waiting up to ${READY_TIMEOUT}s for ${READY_URL}"

deadline=$((SECONDS + READY_TIMEOUT))
until curl -fs -o /dev/null --max-time 5 "$READY_URL"; do
  running || fail "container exited before serving :3001"
  [ "$SECONDS" -lt "$deadline" ] || fail "no response from ${READY_URL} within ${READY_TIMEOUT}s"
  sleep 2
done
echo "Serving after ${SECONDS}s; checking it stays up for ${STABLE_SECONDS}s"

stable_until=$((SECONDS + STABLE_SECONDS))
while [ "$SECONDS" -lt "$stable_until" ]; do
  running || fail "container exited while serving"
  sleep 2
done
curl -fsS -o /dev/null --max-time 5 "$READY_URL" ||
  fail "${READY_URL} stopped answering"

# curl only sees the HTML shell, which answers 200 even when the router
# matches no route: in 1.36.0 the basename became "/canvas/", so "/canvas"
# (where sign-in lands) rendered a blank page (#19405). Open it in a browser
# when Playwright is set up -- the CI workflow only installs it once (the
# rendered page is identical across arches), so skip this check rather than
# crash on a missing module when it isn't on NODE_PATH.
if node -e "require.resolve('playwright')" >/dev/null 2>&1; then
  node "$(dirname "$0")/smoke-canvas-page.cjs" "http://127.0.0.1:${PORT}" "$BASE_PATH" ||
    fail "Canvas at ${BASE_PATH} rendered a blank page"
else
  echo "playwright not installed -- skipping in-browser render check"
fi

echo "Smoke test passed for ${IMAGE}"
