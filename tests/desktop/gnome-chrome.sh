#!/usr/bin/env bash
# The GNOME window chrome of the REAL desktop binary, under a real compositor
# (docs/design/native-ui.md §5, §14):
#
#   An isolated, headless GNOME Shell (own D-Bus session, own XDG dirs, own
#   dconf, so the user's session and settings are never touched) runs
#   src-tauri/target/release/leoposta (from `npx tauri build --no-bundle`) as a
#   Wayland client and as an X11 (Xwayland) client. Mutter's RemoteDesktop API
#   gives real compositor input. Per backend it checks:
#
#     1. GTK draws the window shadow (CSD) and the page draws the rounded body
#     2. the header bar's window controls (shown only after the IPC probe)
#        maximize and restore the window (GDK state seen by the shell)
#     3. double click on the header bar toggles maximize (GNOME default)
#     4. press and move on the header bar moves the window
#     5. dragging the shadow margin resizes the window
#     6. right click on the header bar opens Mutter's window menu
#     7. GNOME's dark style is followed live (portal SettingChanged)
#     8. minimize hides the window
#
#   Then, without a compositor (Xvfb), the window falls back to the square
#   `solid` look without black corners.
#
#   Screenshots (Leoposta light/dark, GNOME Text Editor light/dark under the
#   same conditions) go to test-results/native-ui/ (gitignored). The app runs
#   with LEOPOSTA_GOA=off / LEOPOSTA_GNUPG=off and an empty data dir: no real
#   account is ever on screen.
#
#   tests/desktop/gnome-chrome.sh           (needs gnome-shell, dbus-run-session, python3-pillow)
#   BACKENDS="wayland" tests/desktop/gnome-chrome.sh
set -euo pipefail
[[ -z "${TRACE:-}" ]] || set -x
cd "$(dirname "$0")/../.."
ROOT="$PWD"
BIN="$ROOT/src-tauri/target/release/leoposta"
OUT="$ROOT/test-results/native-ui"
G="$ROOT/tests/desktop/gnome"

if [[ "${1:-}" != --inner && "${1:-}" != --solid ]]; then
  [[ -x "$BIN" ]] || { echo "build it first: npx tauri build --no-bundle" >&2; exit 2; }
  for c in gnome-shell dbus-run-session gsettings; do
    command -v $c >/dev/null || { echo "$c is needed" >&2; exit 2; }
  done
  python3 -c 'import PIL' 2>/dev/null || { echo "python3-pillow is needed" >&2; exit 2; }
  mkdir -p "$OUT"
  S="$(mktemp -d /tmp/leoposta-gnome.XXXXXX)"
  trap 'rm -rf "$S"' EXIT
  mkdir -p "$S"/{config,data,cache,state,run,sysdata/gnome-shell/modes,config/xdg-desktop-portal}
  chmod 700 "$S/run"
  # A session mode without the overview at start-up.
  echo '{"parentMode":"user","hasOverview":false}' > "$S/sysdata/gnome-shell/modes/leoposta-test.json"
  # No RemoteDesktop portal: its consent dialog would block the session.
  printf '[preferred]\ndefault=gnome;gtk;\norg.freedesktop.impl.portal.RemoteDesktop=none\n' \
    > "$S/config/xdg-desktop-portal/portals.conf"
  env -u DISPLAY -u WAYLAND_DISPLAY -u DBUS_SESSION_BUS_ADDRESS -u XAUTHORITY -u GNOME_SETUP_DISPLAY \
    XDG_CONFIG_HOME="$S/config" XDG_DATA_HOME="$S/data" XDG_CACHE_HOME="$S/cache" \
    XDG_STATE_HOME="$S/state" XDG_RUNTIME_DIR="$S/run" \
    XDG_DATA_DIRS="$S/sysdata:${XDG_DATA_DIRS:-/usr/local/share:/usr/share}" \
    XDG_CURRENT_DESKTOP=GNOME XDG_SESSION_TYPE=wayland LP_SESSION="$S" \
    dbus-run-session -- "$0" --inner && st=0 || st=$?
  # --- no compositor: the solid fallback --------------------------------
  if command -v xvfb-run >/dev/null; then
    "$0" --solid
  fi
  exit $st
fi

fail() { echo "FAIL: $*" >&2; exit 1; }
log() { echo "[gnome-chrome] $*"; }

if [[ "${1:-}" == --solid ]]; then
  T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
  cat > "$T/run.sh" <<EOF
#!/usr/bin/env bash
${TRACE:+set -x}
XDG_DATA_HOME="$T/data" XDG_CONFIG_HOME="$T/config" XDG_CACHE_HOME="$T/cache" GDK_BACKEND=x11 \
  WEBKIT_DISABLE_DMABUF_RENDERER=1 LEOPOSTA_GOA=off LEOPOSTA_GNUPG=off setsid "$BIN" > "$T/app.log" 2>&1 &
APP=\$!
for _ in \$(seq 1 80); do grep -q 'window opened' "$T/app.log" && break; sleep 0.25; done
sleep 5
import -window root "$OUT/solid-xvfb.png"
kill \$APP
for _ in \$(seq 1 40); do kill -0 \$APP 2>/dev/null || break; sleep 0.25; done
kill -KILL \$APP 2>/dev/null; wait \$APP 2>/dev/null
exit 0
EOF
  chmod +x "$T/run.sh"
  # No session bus either: never the user's own settings portal, and the
  # GtkSettings fallback (§1.4) gets exercised.
  timeout 120 env -u WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS="unix:path=$T/no-bus" xvfb-run -a -s "-screen 0 1400x900x24" "$T/run.sh"
  grep -q 'portal=false scheme=light accent=blue composited=false' "$T/app.log" || fail "Xvfb run did not detect the missing compositor: $(cat "$T/app.log")"
  read -r x0 y0 x1 y1 < <(python3 -I "$G/locate.py" "$OUT/solid-xvfb.png") || fail "no window in the Xvfb screenshot"
  # Square corners on the window body, never black (no transparency without a compositor).
  for p in "$x0 $y0" "$x1 $y0" "$x0 $y1" "$x1 $y1"; do
    read -r r g b < <(python3 -I "$G/locate.py" "$OUT/solid-xvfb.png" --pixel $p) || fail "pixel $p"
    (( r + g + b > 300 )) || fail "black window corner at $p without a compositor ($r $g $b)"
  done
  log "solid (Xvfb, no compositor): square, no black corners: ok"
  exit 0
fi

# ---------------------------------------------------------------- --inner ---
S="$LP_SESSION"
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'
gsettings set org.gnome.desktop.background picture-uri ''
gsettings set org.gnome.desktop.background picture-uri-dark ''
gsettings set org.gnome.desktop.background picture-options 'none'
gsettings set org.gnome.desktop.background primary-color '#c0bfbc'
gsettings set org.gnome.desktop.wm.preferences button-layout 'appmenu:minimize,maximize,close'
gsettings set org.gnome.desktop.interface color-scheme 'default'

gnome-shell --headless --wayland --virtual-monitor 1400x900 --wayland-display=wayland-leoposta \
  --mode=leoposta-test > "$S/shell.log" 2>&1 &
SHELL_PID=$!
APP=""
cleanup() {
  local st=$?
  [[ -z "$APP" ]] || kill "$APP" 2>/dev/null || true
  kill "$SHELL_PID" 2>/dev/null || true
  wait "$SHELL_PID" 2>/dev/null || true
  exit $st
}
trap cleanup EXIT
for _ in $(seq 1 120); do
  gdbus call --session --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus \
    --method org.freedesktop.DBus.NameHasOwner org.gnome.Shell.Screenshot 2>/dev/null | grep -q true && break
  sleep 0.5
done
export WAYLAND_DISPLAY=wayland-leoposta
export DISPLAY="$(grep -o 'Using public X11 display :[0-9]*' "$S/shell.log" | tail -1 | grep -o ':[0-9]*')"
export XAUTHORITY="$(ls "$XDG_RUNTIME_DIR"/.mutter-Xwaylandauth.* | head -1)"
log "headless GNOME Shell up (Wayland $WAYLAND_DISPLAY, Xwayland $DISPLAY)"

INPUT=(python3 -I "$G/input.py")
shot() { python3 -I "$G/shot.py" full "$1" || fail "screenshot failed"; }
box() { python3 -I "$G/locate.py" "$1" ${2:-}; }
near() { (( $1 - $2 <= $3 && $2 - $1 <= $3 )); }

for BE in ${BACKENDS:-wayland x11}; do
  LOG="$S/app-$BE.log"
  GDK_BACKEND=$BE WEBKIT_DISABLE_DMABUF_RENDERER=1 LEOPOSTA_GOA=off LEOPOSTA_GNUPG=off "$BIN" > "$LOG" 2>&1 &
  APP=$!
  for _ in $(seq 1 120); do grep -q 'window opened' "$LOG" && break; sleep 0.25; done
  grep -q 'window opened' "$LOG" || { cat "$LOG"; fail "$BE: window never opened"; }
  grep -q 'portal=true scheme=light accent=blue composited=true' "$LOG" || fail "$BE: appearance not read from the portal: $(grep appearance "$LOG")"
  sleep 5
  shot "$OUT/leoposta-$BE-light.png"
  read -r x0 y0 x1 y1 < <(box "$OUT/leoposta-$BE-light.png") || fail "$BE: window not found"
  log "$BE: window body at $x0,$y0 - $x1,$y1"
  # 1. GTK shadow just outside the body (above it: the bottom may be off
  #    screen), transparent rounded corner inside it.
  read -r r g b < <(python3 -I "$G/locate.py" "$OUT/leoposta-$BE-light.png" --pixel $((x0 + (x1-x0)/2)) $((y0 - 6))) || fail "pixel"
  (( r < 0xc0 )) || fail "$BE: no window shadow around the window ($r $g $b)"
  read -r r g b < <(python3 -I "$G/locate.py" "$OUT/leoposta-$BE-light.png" --pixel $((x0 + 1)) $((y0 + 1))) || fail "pixel"
  (( r < 220 )) || fail "$BE: window corner is not rounded ($r $g $b)"
  log "$BE: shadow and rounded corners: ok"

  HY=$((y0 + 23)); MAXB=$((x1 - 7 - 17 - 37)); MINB=$((x1 - 7 - 17 - 74)); TX=$((x0 + 700))
  # 2. maximize / restore buttons
  "${INPUT[@]}" move:$MAXB,$HY click sleep:1.5
  grep -q 'window state: maximized' "$LOG" || fail "$BE: maximize button did nothing"
  shot "$OUT/leoposta-$BE-maximized.png"; read -r mx0 my0 mx1 my1 < <(box "$OUT/leoposta-$BE-maximized.png") || fail "$BE: maximized window not found"
  near $mx0 0 4 && near $mx1 1398 4 || fail "$BE: maximized window does not fill the screen ($mx0..$mx1)"
  "${INPUT[@]}" move:$((mx1 - 7 - 17 - 37)),$((my0 + 23)) click sleep:1.5
  [[ "$(grep -c 'window state: normal' "$LOG")" -ge 1 ]] || fail "$BE: restore button did nothing"
  log "$BE: maximize and restore buttons: ok"
  # 3. double click on the header bar
  "${INPUT[@]}" move:$TX,$HY dbl sleep:1.5
  [[ "$(grep -c 'window state: maximized' "$LOG")" -ge 2 ]] || fail "$BE: double click did not maximize"
  "${INPUT[@]}" move:$TX,$((my0 + 23)) dbl sleep:1.5
  [[ "$(grep -c 'window state: normal' "$LOG")" -ge 2 ]] || fail "$BE: second double click did not restore"
  log "$BE: double click toggles maximize: ok"
  # 4. drag the header bar
  shot "$S/before.png"; read -r bx0 by0 bx1 by1 < <(box "$S/before.png") || fail "$BE: window not found before the drag"
  "${INPUT[@]}" move:$TX,$((by0 + 23)) down rel:-4,-2 rel:-100,-40 sleep:0.3 up sleep:1.2
  shot "$S/after.png"; read -r ax0 ay0 ax1 ay1 < <(box "$S/after.png") || fail "$BE: window not found after the drag"
  # The compositor follows from the moment the move starts (after the 4 px
  # threshold and the IPC round trip), so the exact distance varies a little.
  # (Up and left, so that every edge stays on screen for the next steps.)
  (( bx0 - ax0 >= 80 && bx0 - ax0 <= 110 && by0 - ay0 >= 25 && by0 - ay0 <= 48 )) || fail "$BE: drag moved the window by $((ax0-bx0)),$((ay0-by0)), not about -104,-42"
  log "$BE: header bar drag moves the window: ok"
  # 5. resize from the shadow margin on the left edge (the right one may be
  #    off screen after the drag)
  "${INPUT[@]}" move:$((ax0 - 8)),$(((ay0 + ay1) / 2)) down rel:60,0 sleep:0.3 up sleep:1.2
  shot "$S/resized.png"; read -r rx0 ry0 rx1 ry1 < <(box "$S/resized.png") || fail "$BE: window not found after the resize"
  near $((rx0 - ax0)) 60 8 && near $rx1 $ax1 4 || fail "$BE: resize from the shadow moved the left edge by $((rx0-ax0)) (right edge $ax1 -> $rx1), not 60"
  log "$BE: resize from the shadow margin: ok"
  # 6. right click: Mutter's window menu (dark popover next to the pointer)
  "${INPUT[@]}" move:$((rx0 + 500)),$((ry0 + 23)) rclick sleep:1.5
  shot "$OUT/leoposta-$BE-window-menu.png"
  read -r r g b < <(python3 -I "$G/locate.py" "$OUT/leoposta-$BE-window-menu.png" --pixel $((rx0 + 560)) $((ry0 + 23 + 60))) || fail "pixel"
  (( r < 90 )) || fail "$BE: no window menu after right click ($r $g $b)"
  "${INPUT[@]}" esc sleep:0.5
  log "$BE: right click opens the window menu: ok"
  # 7. dark style, live
  gsettings set org.gnome.desktop.interface color-scheme 'prefer-dark'
  sleep 2
  shot "$OUT/leoposta-$BE-dark.png"
  box "$OUT/leoposta-$BE-dark.png" --dark >/dev/null || fail "$BE: the app did not follow the dark style"
  gsettings set org.gnome.desktop.interface color-scheme 'default'
  sleep 1.5
  log "$BE: follows the dark style live: ok"
  # 8. minimize
  "${INPUT[@]}" move:$((rx1 - 7 - 17 - 74)),$((ry0 + 23)) click sleep:1.5
  shot "$S/min.png"
  ! box "$S/min.png" >/dev/null || fail "$BE: minimize did not hide the window"
  log "$BE: minimize: ok"
  kill $APP; wait $APP 2>/dev/null || true
done

# Reference: a libadwaita app under the same conditions.
if command -v gnome-text-editor >/dev/null; then
  for scheme in default prefer-dark; do
    gsettings set org.gnome.desktop.interface color-scheme $scheme
    GDK_BACKEND=wayland gnome-text-editor --standalone > "$S/te.log" 2>&1 &
    TE=$!
    sleep 5
    shot "$OUT/gnome-text-editor-$([[ $scheme == default ]] && echo light || echo dark).png"
    kill $TE; wait $TE 2>/dev/null || true
  done
fi
log "PASS (screenshots in test-results/native-ui/)"
exit 0
