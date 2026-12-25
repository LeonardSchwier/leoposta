#!/usr/bin/env bash
set -euo pipefail

IMAGE="${1:-ghcr.io/leonardschwier/leoposta:latest}"
ENGINE="${CONTAINER_ENGINE:-$(command -v docker || command -v podman)}"
NAME="leoposta-smoke-$$"
PORT="${SMOKE_PORT:-13001}"
TOKEN="smoke-token-0123456789"
container_exists() { "$ENGINE" ps -a --format '{{.Names}}' | grep -x "$NAME" >/dev/null; }
fail() {
  echo "FAIL: $*" >&2
  if container_exists; then "$ENGINE" logs "$NAME" >&2; fi
  exit 1
}
remove_container() { if container_exists; then "$ENGINE" rm -f "$NAME" >/dev/null; fi; }
trap remove_container EXIT

"$ENGINE" run -d --name "$NAME" -p "127.0.0.1:$PORT:3001" -e LEOPOSTA_TOKEN="$TOKEN" "$IMAGE" >/dev/null

for _ in $(seq 1 30); do
  curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break
  sleep 1
done

[ "$(curl -fsS "http://127.0.0.1:$PORT/api/health")" = '{"ok":true}' ] || fail "/api/health"
echo "ok: /api/health returns {\"ok\":true}"

curl -fsS "http://127.0.0.1:$PORT/" | grep -qi '<title>' || fail "frontend index not served"
echo "ok: / serves the frontend"

code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$PORT/api/messages")"
[ "$code" = 401 ] || fail "/api/messages without token returned $code, expected 401"
echo "ok: API rejects requests without a token (401)"

"$ENGINE" exec "$NAME" grep -rqF -e "$TOKEN" -e __LEOPOSTA_TOKEN__ /app/dist && fail "token found in the served files"
echo "ok: no token in the served files"

link="$("$ENGINE" exec "$NAME" node server/link.js)"
[ "$link" = "http://localhost:3001/#token=$TOKEN" ] || fail "unexpected sign-in link"
cookie="$(curl -fsS -o /dev/null -D - -X POST -H "x-leoposta-token: ${link##*=}" "http://127.0.0.1:$PORT/api/session" | sed -n 's/^set-cookie: \([^;]*\).*/\1/ip')"
code="$(curl -s -o /dev/null -w '%{http_code}' -H "cookie: $cookie" -H 'x-leoposta-client: 1' "http://127.0.0.1:$PORT/api/accounts")"
[ "$code" = 200 ] || fail "signed-in request returned $code, expected 200"
echo "ok: the sign-in link opens a session"

uid="$("$ENGINE" exec "$NAME" id -u)"
[ "$uid" != 0 ] || fail "container runs as root"
echo "ok: runs as non-root (uid $uid)"

for _ in $(seq 1 20); do
  status="$("$ENGINE" inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$NAME")"
  [ "$status" = healthy ] && { echo "ok: healthcheck reports healthy"; exit 0; }
  [ -z "$status" ] && { echo "skip: engine does not report health status"; exit 0; }
  sleep 3
done
fail "healthcheck never became healthy (last status: $status)"
