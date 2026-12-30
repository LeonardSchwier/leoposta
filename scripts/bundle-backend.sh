#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SRC="$ROOT"
OUT="$ROOT/src-tauri/resources/backend"

rm -rf "$OUT"
mkdir -p "$OUT/server"

if [[ -n "${NODE_BIN:-}" ]]; then
  NODE_BIN_PATH="$NODE_BIN"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN_PATH="$(command -v node)"
else
  echo "error: node not found on PATH (and NODE_BIN not set)" >&2
  exit 1
fi

cp -L "$NODE_BIN_PATH" "$OUT/node"
chmod 755 "$OUT/node"
echo "bundled node: $NODE_BIN_PATH -> $OUT/node"
"$OUT/node" -v

NODE_LIBS=(libnode.so.127 libuv.so.1 libbrotlidec.so.1 libbrotlienc.so.1 \
           libbrotlicommon.so.1 libcares.so.2 libsqlite3.so.0 \
           libz.so.1 libssl.so.3 libcrypto.so.3)
mkdir -p "$OUT/libs"
shipped=()
linked_libs=""
if linked=$(ldd "$OUT/node" 2>/dev/null); then linked_libs="$linked"; fi
system_libs=""
if cached=$(ldconfig -p 2>/dev/null); then system_libs="$cached"; fi
for name in "${NODE_LIBS[@]}"; do
  base_name=$(awk -v n="$name" '$1==n{print $1; exit}' <<<"$linked_libs")
  [[ -z "$base_name" ]] && base_name="$name"
  so_path=$(awk -v n="$name" '$1==n{print $3; exit}' <<<"$linked_libs")
  [[ -z "$so_path" ]] && so_path=$(awk -v n="$base_name" '$1==n{print $NF; exit}' <<<"$system_libs")
  if [[ -z "$so_path" ]]; then
    for candidate in /lib64/$base_name /usr/lib64/$base_name /lib/x86_64-linux-gnu/$base_name /usr/lib/x86_64-linux-gnu/$base_name; do
      if [[ -e "$candidate" ]]; then so_path="$candidate"; break; fi
    done
  fi
  if [[ -n "$so_path" && -f "$so_path" ]]; then
    cp -L "$so_path" "$OUT/libs/"
    shipped+=("$(basename "$so_path")")
  else
    echo "  - $name (not found; app will fall back to the system copy)"
  fi
done
echo "bundled engine libs: ${shipped[*]:-none} ("$(du -sh "$OUT/libs" 2>/dev/null | awk '{print $1}')")"

SCRATCH="$(mktemp -d)"
trap 'rm -rf "$SCRATCH"' EXIT
cp "$SRC/package.json" "$SRC/package-lock.json" "$SCRATCH/"
(cd "$SCRATCH" && npm ci --omit=dev --no-audit --no-fund --ignore-scripts >/dev/null)
mv "$SCRATCH/node_modules" "$OUT/node_modules"
echo "bundled production node_modules ($(du -sh "$OUT/node_modules" | awk '{print $1}'))"

rsync -a --exclude='*.test.js' \
  "$SRC/server/index.js" "$SRC/server/lib" "$SRC/server/routes" "$OUT/server/"

if command -v rustc >/dev/null && [[ -d "$(rustc --print target-libdir --target wasm32-unknown-unknown)" ]]; then
  (cd "$SRC" && cargo build --locked --manifest-path core/Cargo.toml --release --target wasm32-unknown-unknown &&
    cp "${CARGO_TARGET_DIR:-core/target}/wasm32-unknown-unknown/release/leoposta_core.wasm" "$OUT/server/lib/")
else
  echo "Rust wasm target absent, using tested JavaScript notification fallback" >&2
fi

(cd "$SRC" && npm run build:desktop >/dev/null)
cp -R "$SRC/dist-desktop" "$OUT/dist"

echo
echo "bundle size:"
du -sh "$OUT" 2>/dev/null | awk 'BEGIN{OFS="\t"} {printf "  %s\n", $0}'
du -sh "$OUT"/* 2>/dev/null
echo
echo "ok: $OUT"
