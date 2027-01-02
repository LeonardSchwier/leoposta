#!/usr/bin/env bash
set -euo pipefail
cd "${GITHUB_WORKSPACE:-$(dirname "$0")/..}"

unit=()
server=()
mock_e2e=()
real_e2e=()
desktop_smoke=0
native_notification=0
android_unit=0
unknown=()
for file in "$@"; do
  case "$file" in
    src/*) unit+=("$file") ;;
    server/* | scripts/*) server+=("$file") ;;
    tests/e2e-real/*) real_e2e+=("$file") ;;
    tests/e2e/*) mock_e2e+=("$file") ;;
    tests/desktop/webkit-smoke.py | tests/desktop/test-drag-frame.py | tests/desktop/run-desktop-smoke.sh) desktop_smoke=1 ;;
    tests/desktop/native-notification.py | tests/desktop/native-notification.sh) native_notification=1 ;;
    android/app/src/test/*.kt) android_unit=1 ;;
    *) unknown+=("$file") ;;
  esac
done

if (( ${#unknown[@]} )); then
  echo "test-files: no runner for ${unknown[*]}; add its directory to scripts/test-files.sh" >&2
  exit 2
fi
if (( ${#unit[@]} )); then npx vitest run "${unit[@]}"; fi
if (( ${#server[@]} )); then LEOPOSTA_KEYRING=off LEOPOSTA_GNUPG=off node --test "${server[@]}"; fi
if (( ${#mock_e2e[@]} )); then npx playwright test "${mock_e2e[@]}"; fi
if (( ${#real_e2e[@]} )); then bash tests/stack/run-e2e.sh "${real_e2e[@]}"; fi
if (( desktop_smoke )); then bash tests/desktop/run-desktop-smoke.sh; fi
if (( native_notification )); then
  npm run tauri -- build --no-bundle --ci
  tests/desktop/native-notification.sh
fi
if (( android_unit )); then android/gradlew -p android testReleaseUnitTest; fi
