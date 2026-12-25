#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export LC_ALL=C.UTF-8

npx vite build --outDir dist-e2e --emptyOutDir >/dev/null
LEOPOSTA_DESKTOP=1 npx vite build --outDir dist-e2e-desktop --emptyOutDir >/dev/null
echo "built dist-e2e (pwa) and dist-e2e-desktop (desktop)"

status=0
for layout in ${E2E_LAYOUTS:-slash dot}; do
  tests/stack/stack.sh up "$layout"
  echo "=== e2e (layout: $layout)"
  E2E_LAYOUT=$layout npx playwright test -c playwright.real.config.ts "$@" || status=1
  [[ -n "${KEEP_STACK:-}" ]] || tests/stack/stack.sh down
done
exit $status
