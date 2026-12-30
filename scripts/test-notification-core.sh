#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
cargo build --manifest-path core/Cargo.toml --locked --release --target wasm32-unknown-unknown
tmp=$(mktemp -d "$PWD/.core-test.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
cp -R server "$tmp/"
cp "${CARGO_TARGET_DIR:-core/target}/wasm32-unknown-unknown/release/leoposta_core.wasm" "$tmp/server/lib/"
node --test "$tmp/server/newMail.test.js"
node --input-type=module - "$tmp" <<'JS'
import assert from 'node:assert/strict'
import { advance } from './server/lib/notificationCore.js'
const native = await import(process.argv[2] + '/server/lib/notificationCore.js')
assert.equal(native.shared, true)
for (const previous of [-1, 0, 3, 4294967295]) {
  for (const validity of [0, 1, 2, 4294967296]) {
    for (const latest of [0, 1, 3, 4, 4294967295, 4294967296]) {
      const args = [previous, validity, 1, latest]
      assert.equal(native.advance(...args), advance(...args))
    }
  }
}
JS
