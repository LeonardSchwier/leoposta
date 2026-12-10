#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"
BACKEND="$ROOT/src-tauri/resources/backend"
OUT="${1:-$ROOT/assets/screenshots}"
export E2E_STACK_ID="${E2E_STACK_ID:-8}"

command -v xvfb-run >/dev/null || { echo "xvfb-run is needed" >&2; exit 2; }
[[ -x "$BACKEND/node" ]] || npm run --silent bundle:backend >/dev/null

tests/stack/stack.sh up slash
BACKEND_PID=""; DATA_DIR=""
cleanup() {
  [[ -z "$BACKEND_PID" ]] || { kill "$BACKEND_PID" 2>/dev/null || true; wait "$BACKEND_PID" 2>/dev/null || true; }
  [[ -z "$DATA_DIR" ]] || rm -rf "$DATA_DIR"
  tests/stack/stack.sh down >/dev/null
}
trap cleanup EXIT

PORT="$(python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')"
TOKEN="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
DATA_DIR="$(mktemp -d)"
(cd "$BACKEND/server" && exec env -u ALLOWED_ORIGINS -u LEOPOSTA_DIST_DIR PORT="$PORT" HOST=127.0.0.1 \
  LD_LIBRARY_PATH="$BACKEND/libs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" LEOPOSTA_DATA_DIR="$DATA_DIR" LEOPOSTA_TOKEN="$TOKEN" \
  LEOPOSTA_GOA=off LEOPOSTA_GNUPG=off ALLOWED_ORIGINS="http://127.0.0.1:$PORT" "$BACKEND/node" "$BACKEND/server/index.js") >"$DATA_DIR/backend.log" 2>&1 &
BACKEND_PID=$!
for _ in $(seq 1 100); do curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1 && break; sleep 0.2; done
node tests/desktop/seed-readme.mjs "http://127.0.0.1:$PORT" "$TOKEN" >/dev/null

export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_GPU=1
mkdir -p "$OUT"
for theme in light dark; do
  STEPS="$(mktemp)"
  sed "s/{theme}/$theme/g" tests/desktop/readme-steps.json >"$STEPS"
  flags=(); [[ $theme == dark ]] && flags=(--dark)
  env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a -s "-screen 0 1600x1000x24" \
    python3 -I tests/desktop/webkit-shots.py "http://127.0.0.1:$PORT/" --token "$TOKEN" --steps "$STEPS" --out "$OUT" "${flags[@]}"
  rm -f "$STEPS"
done
