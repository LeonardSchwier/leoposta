#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

ENGINE="${CONTAINER_ENGINE:-$(command -v docker >/dev/null && echo docker || echo podman)}"
SID="${E2E_STACK_ID:-0}"
IMAP_PORT=$((3143 + 10 * SID))
SMTP_PORT=$((3587 + 10 * SID))
DAV_PORT=$((5233 + 10 * SID))
DOVECOT_NAME="leoposta-e2e-dovecot-$SID"
RADICALE_NAME="leoposta-e2e-radicale-$SID"
STATE=".e2e-real/stack-$SID"
DOVECOT_IMAGE="${DOVECOT_IMAGE:-docker.io/dovecot/dovecot:latest}"
RADICALE_IMAGE="${RADICALE_IMAGE:-docker.io/tomsquest/docker-radicale:latest}"

wait_tcp() {
  for _ in $(seq 1 60); do
    if (exec 3<>"/dev/tcp/$1/$2") 2>/dev/null; then return 0; fi
    sleep 0.5
  done
  echo "error: $3 did not come up on $1:$2" >&2; return 1
}

down() {
  local name
  for name in "$DOVECOT_NAME" "$RADICALE_NAME"; do
    if "$ENGINE" ps -a --format '{{.Names}}' | grep -x "$name" >/dev/null; then "$ENGINE" rm -f "$name" >/dev/null; fi
  done
  if [[ -f "$STATE/smtp.pid" ]]; then
    local pid; pid="$(cat "$STATE/smtp.pid")"
    if kill -0 "$pid" 2>/dev/null; then kill "$pid"; fi
    rm -f "$STATE/smtp.pid"
  fi
}

up() {
  local layout="${1:-slash}"
  down
  rm -rf "$STATE"; mkdir -p "$STATE"
  "$ENGINE" run -d --name "$DOVECOT_NAME" \
    -e USER_PASSWORD=pass \
    -p "127.0.0.1:$IMAP_PORT:31143" \
    -v "$PWD/tests/stack/dovecot-$layout.conf:/etc/dovecot/conf.d/zz-leoposta.conf:ro,Z" \
    "$DOVECOT_IMAGE" >/dev/null
  "$ENGINE" run -d --name "$RADICALE_NAME" \
    -p "127.0.0.1:$DAV_PORT:5232" \
    -v "$PWD/tests/stack/radicale.conf:/config/config:ro,Z" \
    "$RADICALE_IMAGE" >/dev/null
  wait_tcp 127.0.0.1 "$IMAP_PORT" "Dovecot"
  wait_tcp 127.0.0.1 "$DAV_PORT" "Radicale"
  local inbox=INBOX
  IMAP_PORT="$IMAP_PORT" SMTP_PORT="$SMTP_PORT" SMTP_LOG="$STATE/smtp.jsonl" STACK_INBOX="$inbox" \
    nohup node tests/stack/smtp-sink.mjs >"$STATE/smtp.log" 2>&1 &
  echo $! >"$STATE/smtp.pid"
  wait_tcp 127.0.0.1 "$SMTP_PORT" "SMTP sink"
  echo "$layout" >"$STATE/layout"
  echo "stack up ($layout): imap :$IMAP_PORT smtp :$SMTP_PORT dav :$DAV_PORT"
}

stop_imap() { "$ENGINE" stop -t 1 "$DOVECOT_NAME" >/dev/null; echo "imap stopped"; }

wait_imap_greeting() {
  local line
  for _ in $(seq 1 60); do
    if exec 3<>"/dev/tcp/127.0.0.1/$IMAP_PORT" 2>/dev/null; then
      line=""
      read -r -t 2 -u 3 line || true
      exec 3<&- 3>&-
      if [[ "$line" == "* OK"* ]]; then return 0; fi
    fi
    sleep 0.5
  done
  echo "error: Dovecot did not greet on 127.0.0.1:$IMAP_PORT" >&2; return 1
}

start_imap() {
  "$ENGINE" start "$DOVECOT_NAME" >/dev/null
  wait_imap_greeting
  echo "imap started"
}

wait_dav_response() {
  local line
  for _ in $(seq 1 60); do
    if exec 3<>"/dev/tcp/127.0.0.1/$DAV_PORT" 2>/dev/null; then
      line=""
      printf 'GET / HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n' >&3
      read -r -t 2 -u 3 line || true
      exec 3<&- 3>&-
      if [[ "$line" == HTTP/* ]]; then return 0; fi
    fi
    sleep 0.5
  done
  echo "error: Radicale did not answer on 127.0.0.1:$DAV_PORT" >&2; return 1
}

case "${1:-}" in
  up) up "${2:-slash}" ;;
  down) down; echo "stack down" ;;
  stop-imap) stop_imap ;;
  start-imap) start_imap ;;
  stop-dav) "$ENGINE" stop -t 1 "$RADICALE_NAME" >/dev/null; echo "dav stopped" ;;
  start-dav) "$ENGINE" start "$RADICALE_NAME" >/dev/null; wait_dav_response; echo "dav started" ;;
  *) echo "usage: $0 up [slash|dot] | down | stop-imap | start-imap | stop-dav | start-dav" >&2; exit 2 ;;
esac
