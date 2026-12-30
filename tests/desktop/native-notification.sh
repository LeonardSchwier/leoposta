#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
bin="$PWD/src-tauri/target/release/leoposta"
[[ -x "$bin" ]] || { echo "Build the Tauri application first" >&2; exit 2; }
export E2E_STACK_ID="${E2E_STACK_ID:-48}"
profile="$(mktemp -d)"
cleanup() {
  tests/stack/stack.sh down
  rm -rf "$profile"
}
trap cleanup EXIT
tests/stack/stack.sh up slash
mkdir -m 700 "$profile/runtime"
env -u WAYLAND_DISPLAY -u AT_SPI_BUS_ADDRESS -u NO_AT_BRIDGE -u DBUS_SESSION_BUS_ADDRESS \
  HOME="$profile" XDG_RUNTIME_DIR="$profile/runtime" XDG_DATA_HOME="$profile/data" \
  XDG_CONFIG_HOME="$profile/config" XDG_CACHE_HOME="$profile/cache" GSETTINGS_BACKEND=memory \
  GDK_BACKEND=x11 GTK_MODULES=gail:atk-bridge WEBKIT_DISABLE_DMABUF_RENDERER=1 \
  LEOPOSTA_GOA=off LEOPOSTA_GNUPG=off LEOPOSTA_KEYRING=off LEOPOSTA_NEW_MAIL_INTERVAL_MS=1000 \
  dbus-run-session -- xvfb-run -a -s "-screen 0 1600x1000x24" \
  python3 -I tests/desktop/native-notification.py "$bin"
