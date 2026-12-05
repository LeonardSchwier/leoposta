#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$HOME/.local/bin:$PATH"

update_desktop() {
  local want have
  want="$(git rev-parse --short=12 HEAD)"
  have=""
  if [ -L "$HOME/.local/lib/leoposta/current" ]; then
    have="$(basename "$(readlink "$HOME/.local/lib/leoposta/current")")"
  fi
  if [ "$have" = "$want" ]; then
    echo "leoposta desktop: already at $want"
    return 0
  fi
  echo "leoposta desktop: $have -> $want"
  if [ -x tests/desktop/run-desktop-smoke.sh ] && ! E2E_STACK_ID=9 tests/desktop/run-desktop-smoke.sh; then
    echo "leoposta desktop: WebKitGTK smoke failed, keeping $have" >&2
    return 1
  fi
  if ! bash scripts/install-desktop.sh; then
    echo "leoposta desktop: build failed, keeping $have" >&2
    return 1
  fi
}

OLD_HEAD=$(git rev-parse HEAD)
git fetch github main --quiet

NEW_HEAD=$(git rev-parse github/main)
if [ "$OLD_HEAD" = "$NEW_HEAD" ]; then
  echo "leoposta: already up to date ($OLD_HEAD)"
  update_desktop
  exit $?
fi

echo "leoposta: updating $OLD_HEAD -> $NEW_HEAD"
git merge --ff-only github/main

rollback() {
  echo "leoposta: update failed, rolling back to $OLD_HEAD" >&2
  git reset --hard "$OLD_HEAD"
  if ! npm ci --no-audit --no-fund >/dev/null 2>&1; then
    echo "leoposta: rollback: npm ci failed on $OLD_HEAD" >&2
  elif ! npm run build >/dev/null 2>&1; then
    echo "leoposta: rollback: build failed on $OLD_HEAD" >&2
  fi
  systemctl --user restart leoposta.service
  exit 1
}
trap rollback ERR

npm ci --no-audit --no-fund
npm run typecheck
npm test
npm run test:server
E2E_STACK_ID=9 npm run test:e2e:real
npm run build

systemctl --user restart leoposta.service
sleep 2
curl -sf http://127.0.0.1:3001/api/health >/dev/null

trap - ERR
echo "leoposta: updated to $NEW_HEAD and healthy"

update_desktop
