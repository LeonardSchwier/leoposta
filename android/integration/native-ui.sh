#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
layout="${1:-slash}"
[[ "$layout" == slash || "$layout" == dot ]] || { echo "Expected slash or dot" >&2; exit 2; }
[[ "${ANDROID_SERIAL:-}" =~ ^emulator-[0-9]+$ ]] || { echo "Select a dedicated emulator with ANDROID_SERIAL" >&2; exit 2; }
device=(adb -s "$ANDROID_SERIAL")
[[ "$("${device[@]}" shell getprop ro.kernel.qemu)" == 1 && "$("${device[@]}" shell getprop sys.boot_completed)" == 1 ]] || { echo "The test emulator is not ready" >&2; exit 2; }
"${device[@]}" install --no-streaming -r -t android/app/build/outputs/apk/debug/app-debug.apk
"${device[@]}" install --no-streaming -r -t android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
export E2E_STACK_ID=77
tmp=$(mktemp -d)
cleanup() {
  rm -f "$tmp/key.pem" "$tmp/cert.pem"
  rmdir "$tmp"
  tests/stack/stack.sh down
}
trap cleanup EXIT
tests/stack/stack.sh up "$layout"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=localhost -addext subjectAltName=DNS:localhost \
    -keyout "$tmp/key.pem" -out "$tmp/cert.pem" 2>/dev/null
node android/integration/native-ui.mjs "$tmp" "$layout"
