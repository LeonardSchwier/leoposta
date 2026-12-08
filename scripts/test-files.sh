#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

unit=()
server=()
mock_e2e=()
real_e2e=()
desktop_smoke=0
unknown=()
for file in "$@"; do
  case "$file" in
    src/*) unit+=("$file") ;;
    server/* | scripts/*) server+=("$file") ;;
    tests/e2e-real/*) real_e2e+=("$file") ;;
    tests/e2e/*) mock_e2e+=("$file") ;;
    tests/desktop/webkit-smoke.py | tests/desktop/run-desktop-smoke.sh) desktop_smoke=1 ;;
    *) unknown+=("$file") ;;
  esac
done

if (( ${#unknown[@]} )); then
  echo "test-files: no runner for ${unknown[*]}; add its directory to scripts/test-files.sh" >&2
  exit 2
fi
if (( ${#unit[@]} )); then npx vitest run "${unit[@]}"; fi
if (( ${#server[@]} )); then LEOPOSTA_GNUPG=off node --test "${server[@]}"; fi
if (( ${#mock_e2e[@]} )); then npx playwright test "${mock_e2e[@]}"; fi
if (( ${#real_e2e[@]} )); then bash tests/stack/run-e2e.sh "${real_e2e[@]}"; fi
if (( desktop_smoke )); then bash tests/desktop/run-desktop-smoke.sh; fi
