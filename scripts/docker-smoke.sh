#!/usr/bin/env bash
# Smoke test of a built image (mocked: no real GitHub or Anthropic calls; the token is a placeholder).
# Usage: scripts/docker-smoke.sh [image]   (default engineering-pulse:ci)
set -euo pipefail

IMAGE="${1:-engineering-pulse:ci}"
NAME="pulse-smoke-$$"
PORT="${SMOKE_PORT:-3999}"
BASE="http://127.0.0.1:${PORT}"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT

docker run -d --name "$NAME" -p "127.0.0.1:${PORT}:3000" --read-only --tmpfs /tmp \
  --cap-drop ALL --security-opt no-new-privileges:true \
  -e GITHUB_TOKEN=placeholder-not-a-real-token "$IMAGE" >/dev/null

status=""
for _ in $(seq 1 30); do
  status="$(docker inspect -f '{{.State.Health.Status}}' "$NAME")"
  [ "$status" = healthy ] && break
  sleep 2
done
if [ "$status" != healthy ]; then
  docker logs "$NAME"
  echo "container did not become healthy (status: ${status})" >&2
  exit 1
fi

expect() { # expect <status> <path> [body substring]
  local body code
  body="$(curl -s -w '\n%{http_code}' "${BASE}$2")"
  code="$(tail -n1 <<<"$body")"
  body="$(sed '$d' <<<"$body")"
  if [ "$code" != "$1" ] || [[ "$body" != *"${3:-}"* ]]; then
    echo "FAIL GET $2: expected $1 ${3:-}, got ${code} ${body}" >&2
    exit 1
  fi
  echo "ok   GET $2 -> ${code}"
}

expect 200 /healthz '"status":"ok"'
expect 200 /readyz '"status":"ready"'
expect 200 / '<div id="root"></div>'
expect 200 /api/v1/repos '"repositories":[]'
expect 404 /api/v1/repos/fastify/fastify/metrics REPO_NOT_SYNCED
expect 503 /api/v1/repos/fastify/fastify/insights LLM_NOT_CONFIGURED
expect 400 '/api/v1/repos/fastify/fastify/metrics?from=nope' VALIDATION_ERROR

uid="$(docker exec "$NAME" id -u)"
[ "$uid" != 0 ] || { echo "FAIL container runs as root" >&2; exit 1; }
echo "ok   runs as uid ${uid}"
echo "smoke test passed"
