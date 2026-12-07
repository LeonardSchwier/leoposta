#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT="$PWD"
BIN="$ROOT/src-tauri/target/release/leoposta"
DRIVER="$ROOT/tests/desktop/gnome/chrome_test.py"

[[ -x "$BIN" ]] || { echo "build it first: npx tauri build --no-bundle" >&2; exit 2; }
for c in gnome-shell dbus-run-session gsettings xvfb-run import; do
  command -v "$c" >/dev/null || { echo "$c is needed" >&2; exit 2; }
done
python3 -c 'import PIL' 2>/dev/null || { echo "python3-pillow is needed" >&2; exit 2; }

S="$(mktemp -d /tmp/leoposta-gnome.XXXXXX)"
trap 'rm -rf "$S"' EXIT
mkdir -p "$S"/{config,data,cache,state,run,sysdata/gnome-shell/modes,config/xdg-desktop-portal}
chmod 700 "$S/run"
echo '{"parentMode":"user","hasOverview":false}' > "$S/sysdata/gnome-shell/modes/leoposta-test.json"
printf '[preferred]\ndefault=gnome;gtk;\norg.freedesktop.impl.portal.RemoteDesktop=none\n' \
  > "$S/config/xdg-desktop-portal/portals.conf"

session=0
env -u DISPLAY -u WAYLAND_DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u XAUTHORITY -u GNOME_SETUP_DISPLAY \
  XDG_CONFIG_HOME="$S/config" XDG_DATA_HOME="$S/data" XDG_CACHE_HOME="$S/cache" \
  XDG_STATE_HOME="$S/state" XDG_RUNTIME_DIR="$S/run" \
  XDG_DATA_DIRS="$S/sysdata:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}" \
  XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland LEOPOSTA_GOA=off \
  dbus-run-session -- python3 -I "$DRIVER" session --dir "$S" --backends "${BACKENDS:-wayland x11}" || session=$?

mkdir -p "$S/solid"
solid=0
env -u WAYLAND_DISPLAY XDG_DATA_HOME="$S/solid/data" XDG_CONFIG_HOME="$S/solid/config" XDG_CACHE_HOME="$S/solid/cache" \
  DBUS_SESSION_BUS_ADDRESS="unix:path=$S/no-bus" LEOPOSTA_GOA=off \
  xvfb-run -a -s "-screen 0 1400x900x24" python3 -I "$DRIVER" solid --dir "$S/solid" || solid=$?

(( session == 0 && solid == 0 ))
