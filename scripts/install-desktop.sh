#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
export PATH="$HOME/.cargo/bin:$PATH"

APP_ID="org.schwier.leoposta"
LIB="$HOME/.local/lib/leoposta"
BIN="$HOME/.local/bin"
APPS="$HOME/.local/share/applications"
ICONS="$HOME/.local/share/icons/hicolor"

PIN=0
[[ "${1:-}" == "--pin" ]] && PIN=1

REV="$(git rev-parse --short=12 HEAD)"
git diff --quiet HEAD -- . ':!package-lock.json' || REV="$REV-dirty"

npx tauri build --no-bundle
REL="$ROOT/src-tauri/target/release"
[[ -x "$REL/leoposta" && -f "$REL/backend/server/index.js" ]] || {
  echo "error: build output incomplete in $REL" >&2; exit 1; }

DEST="$LIB/$REV"
rm -rf "$DEST.tmp"
mkdir -p "$DEST.tmp"
PRODUCT="$(node -p "require('./src-tauri/tauri.conf.json').productName")"
mkdir -p "$DEST.tmp/bin" "$DEST.tmp/lib/$PRODUCT"
cp "$REL/leoposta" "$DEST.tmp/bin/"
cp -R "$REL/backend" "$DEST.tmp/lib/$PRODUCT/backend"
rm -rf "$DEST"
mv "$DEST.tmp" "$DEST"

ln -sfn "$REV" "$LIB/current.new" && mv -T "$LIB/current.new" "$LIB/current"
mkdir -p "$BIN"
ln -sfn "$LIB/current/bin/leoposta" "$BIN/leoposta"

MASTER="$ROOT/src-tauri/icons/icon.png"
for s in 16 24 32 48 64 128 256 512; do
  mkdir -p "$ICONS/${s}x${s}/apps"
  if command -v magick >/dev/null; then
    magick "$MASTER" -filter Lanczos -resize "${s}x${s}" "$ICONS/${s}x${s}/apps/$APP_ID.png"
  elif [[ $s == 512 ]]; then
    cp "$MASTER" "$ICONS/512x512/apps/$APP_ID.png"
  fi
done

mkdir -p "$APPS"
cat > "$APPS/$APP_ID.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Leoposta
GenericName=Mail Client
Comment=Local-first mail client
Exec=$LIB/current/bin/leoposta
TryExec=$LIB/current/bin/leoposta
Icon=$APP_ID
Terminal=false
Categories=Network;Email;
Keywords=mail;email;imap;smtp;
StartupNotify=true
StartupWMClass=leoposta
EOF

if command -v update-desktop-database >/dev/null; then update-desktop-database "$APPS"; fi
if command -v gtk-update-icon-cache >/dev/null; then gtk-update-icon-cache -f -t "$ICONS"; fi

if [[ $PIN == 1 ]] && command -v gsettings >/dev/null; then
  favs="$(gsettings get org.gnome.shell favorite-apps)"
  if [[ "$favs" != *"'$APP_ID.desktop'"* ]]; then
    gsettings set org.gnome.shell favorite-apps "${favs%]}, '$APP_ID.desktop']"
    echo "pinned to dock"
  fi
fi

ls -1dt "$LIB"/*/ 2>/dev/null | grep -v '/current/$' | tail -n +3 | xargs -r rm -rf

echo "leoposta desktop: installed $REV -> $LIB/current"
