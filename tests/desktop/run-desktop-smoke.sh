#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"
BACKEND="$ROOT/src-tauri/resources/backend"
OUT="$ROOT/.e2e-real/desktop"

log() { echo "[desktop-smoke] $*"; }

if [[ -z "${SKIP_BUNDLE:-}" || ! -x "$BACKEND/node" ]]; then
  log "building the desktop bundle (npm run bundle:backend)"
  npm run --silent bundle:backend >/dev/null
fi
for f in node server/index.js dist/index.html; do
  [[ -e "$BACKEND/$f" ]] || { echo "missing $BACKEND/$f" >&2; exit 1; }
done

SMOKE=(python3 -I "$ROOT/tests/desktop/webkit-smoke.py")
export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_GPU=1
DRAG_SMOKE=()
if [[ "${SMOKE_DISPLAY:-}" != real ]] && command -v xvfb-run >/dev/null; then
  DRAG_SMOKE=(env -u WAYLAND_DISPLAY GDK_BACKEND=x11 GDK_SCALE=2 xvfb-run -a -s "-screen 0 2600x1800x24" "${SMOKE[@]}")
  SMOKE=(env -u WAYLAND_DISPLAY GDK_BACKEND=x11 xvfb-run -a -s "-screen 0 1600x1000x24" "${SMOKE[@]}")
  log "display: xvfb-run"
elif [[ -n "${WAYLAND_DISPLAY:-}${DISPLAY:-}" ]]; then
  log "display: current session (${WAYLAND_DISPLAY:-$DISPLAY})"
else
  echo "no display and no xvfb-run" >&2; exit 2
fi

BACKEND_PID=""
DATA_DIR=""
stop_backend() {
  if [[ -n "$BACKEND_PID" ]]; then
    if kill -0 "$BACKEND_PID" 2>/dev/null; then kill "$BACKEND_PID"; fi
    local backend_status=0
    wait "$BACKEND_PID" || backend_status=$?
    if [[ $backend_status -ne 0 && $backend_status -ne 143 ]]; then
      echo "bundled backend exited with status $backend_status" >&2
    fi
    BACKEND_PID=""
  fi
  [[ -z "$DATA_DIR" ]] || rm -rf "$DATA_DIR"
  DATA_DIR=""
}
cleanup() {
  stop_backend
  [[ -n "${KEEP_STACK:-}" ]] || tests/stack/stack.sh down >/dev/null
}
trap cleanup EXIT

free_port() { python3 -I -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])'; }

start_backend() {
  PORT="$(free_port)"
  TOKEN="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  DATA_DIR="$(mktemp -d)"
  local env=(PORT="$PORT" HOST=127.0.0.1
             LD_LIBRARY_PATH="$BACKEND/libs${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
             LEOPOSTA_DATA_DIR="$DATA_DIR" LEOPOSTA_TOKEN="$TOKEN"
             LEOPOSTA_GOA=off
             LEOPOSTA_GNUPG=off
             LEOPOSTA_KEYRING=off)
  case "$1" in
    with-origins) env+=(ALLOWED_ORIGINS="http://127.0.0.1:$PORT") ;;
    foreign-origin) env+=(ALLOWED_ORIGINS="http://127.0.0.1:1") ;;
    without-origins) ;;
  esac
  (cd "$BACKEND/server" && exec env -u ALLOWED_ORIGINS -u LEOPOSTA_DIST_DIR "${env[@]}" "$BACKEND/node" "$BACKEND/server/index.js") \
    >"$OUT/backend-$1.log" 2>&1 &
  BACKEND_PID=$!
  if node tests/stack/wait-greeting.mjs http "$PORT" && curl -fsS "http://127.0.0.1:$PORT/api/health" >/dev/null 2>&1; then
    log "bundled backend pid=$BACKEND_PID on 127.0.0.1:$PORT ($1)"
    return 0
  fi
  cat "$OUT/backend-$1.log" >&2
  echo "bundled backend did not come up" >&2
  return 1
}

tests/stack/stack.sh up slash
mkdir -p "$OUT"

start_backend foreign-origin
st=0
"${SMOKE[@]}" "http://127.0.0.1:$PORT/" --token "$TOKEN" --timeout 20 >"$OUT/selftest.log" 2>&1 || st=$?
stop_backend
if [[ $st -ne 1 ]] || ! grep -q 'resource: <script' "$OUT/selftest.log"; then
  cat "$OUT/selftest.log" >&2
  echo "SELF-TEST FAILED: the smoke did not catch the 403'd module script (exit $st)" >&2
  exit 1
fi
log "self-test ok: with a foreign ALLOWED_ORIGINS the smoke fails as it must:"
grep -E '^\s+(resource|failure|api):' "$OUT/selftest.log" | head -5 | sed 's/^/    /'

start_backend without-origins
"${SMOKE[@]}" "http://127.0.0.1:$PORT/" --token "$TOKEN" --timeout 20 >"$OUT/no-origins.log" 2>&1 \
  || { cat "$OUT/no-origins.log" >&2; echo "without ALLOWED_ORIGINS the app did not load (own origin must be trusted by default)" >&2; exit 1; }
stop_backend
log "without ALLOWED_ORIGINS the app loads (own origin trusted by default)"

start_backend with-origins
SUBJECT="Desktop smoke $(date +%s)"
BODY="Hello from the WebKitGTK smoke test."
ACCOUNT="$(node tests/desktop/seed-account.mjs "http://127.0.0.1:$PORT" "$TOKEN" "$SUBJECT" "$BODY" pdf)"
log "account: $ACCOUNT"
"${SMOKE[@]}" "http://127.0.0.1:$PORT/" --token "$TOKEN" --shell \
  --click-text "$SUBJECT" --expect-text "$BODY" \
  --open-pdf square.pdf --open-pdf square.pdf.gpg \
  --download square.pdf --download-base64 "$(node --input-type=module -e "import { squarePdf } from './server/fixtures/pdf.js'; process.stdout.write(squarePdf().toString('base64'))")" \
  --screenshot "$OUT/desktop-webkit.png"

if [[ ${#DRAG_SMOKE[@]} -gt 0 ]]; then
  python3 -I "$ROOT/tests/desktop/test-drag-frame.py"
  command -v xdotool >/dev/null || { echo "xdotool is needed for the drag step (apt/dnf install xdotool)" >&2; exit 2; }
  command -v import >/dev/null || { echo "ImageMagick (import) is needed to measure the drag chip (apt/dnf install imagemagick)" >&2; exit 2; }
  "${DRAG_SMOKE[@]}" "http://127.0.0.1:$PORT/" --token "$TOKEN" \
    --click-text "$SUBJECT" --expect-text "$BODY" --drag-to-folder Archive \
    --drag-scale 2 --drag-screenshot "$OUT/desktop-webkit-drag.png"
  log "drag onto Archive at GDK_SCALE=2: PASS"
else
  log "drag step not run: it needs Xvfb (SMOKE_DISPLAY=real uses the session display)"
fi
log "PASS"
