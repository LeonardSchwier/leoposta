#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

ENGINE="${CONTAINER_ENGINE:-$(command -v docker >/dev/null && echo docker || echo podman)}"
SID="${E2E_STACK_ID:-0}"
IMAP_PORT=$((3143 + 10 * SID))
SMTP_PORT=$((3587 + 10 * SID))
DAV_PORT=$((5233 + 10 * SID))
IMAP_UPSTREAM=$((IMAP_PORT + 20000))
DAV_UPSTREAM=$((DAV_PORT + 20000))
DOVECOT_NAME="leoposta-e2e-dovecot-$SID"
RADICALE_NAME="leoposta-e2e-radicale-$SID"
STATE=".e2e-real/stack-$SID"
DOVECOT_IMAGE="${DOVECOT_IMAGE:-docker.io/dovecot/dovecot:latest}"
RADICALE_IMAGE="${RADICALE_IMAGE:-docker.io/tomsquest/docker-radicale:latest}"

wait_tcp() {
  if node tests/stack/wait-tcp.mjs "$1" "$2"; then return 0; fi
  echo "error: $3 did not come up on $1:$2" >&2; return 1
}

start_proxy() {
  local log="$STATE/$1-proxy.log"
  : >"$log"
  nohup node tests/stack/tcp-proxy.mjs "$2" "$3" >"$log" 2>&1 &
  echo $! >"$STATE/$1-proxy.pid"
  if ! WAIT_LOG_MS=10000 node tests/stack/wait-log.mjs "$log" "listening on $2"; then
    echo "error: $1 proxy could not listen on port $2 (is another stack with this E2E_STACK_ID still running?)" >&2
    cat "$log" >&2
    return 1
  fi
}

stop_pid_file() {
  [[ -f "$1" ]] || return 0
  local pid; pid="$(cat "$1")"
  if grep -qaE 'tcp-proxy\.mjs|smtp-sink\.mjs' "/proc/$pid/cmdline" 2>/dev/null && kill "$pid" 2>/dev/null; then
    node tests/stack/wait-exit.mjs "$pid"
  fi
  rm -f "$1"
}

down() {
  local name
  for name in "$DOVECOT_NAME" "$RADICALE_NAME"; do
    if "$ENGINE" ps -a --format '{{.Names}}' | grep -x "$name" >/dev/null; then "$ENGINE" rm -fv "$name" >/dev/null; fi
  done
  stop_pid_file "$STATE/imap-proxy.pid"
  stop_pid_file "$STATE/dav-proxy.pid"
  stop_pid_file "$STATE/smtp.pid"
}

start_smtp() {
  IMAP_PORT="$IMAP_PORT" SMTP_PORT="$SMTP_PORT" SMTP_LOG="$STATE/smtp.jsonl" STACK_INBOX=INBOX \
    nohup node tests/stack/smtp-sink.mjs >>"$STATE/smtp.log" 2>&1 &
  echo $! >"$STATE/smtp.pid"
  wait_tcp 127.0.0.1 "$SMTP_PORT" "SMTP sink"
}

stop_smtp() {
  stop_pid_file "$STATE/smtp.pid"
  echo "smtp stopped"
}

up() {
  local layout="${1:-slash}"
  down
  rm -rf "$STATE"; mkdir -p "$STATE"
  "$ENGINE" run -d --name "$DOVECOT_NAME" \
    -e USER_PASSWORD=pass \
    -p "127.0.0.1:$IMAP_UPSTREAM:31143" \
    -v "$PWD/tests/stack/dovecot-$layout.conf:/etc/dovecot/conf.d/zz-leoposta.conf:ro,Z" \
    "$DOVECOT_IMAGE" >/dev/null
  "$ENGINE" run -d --name "$RADICALE_NAME" \
    -p "127.0.0.1:$DAV_UPSTREAM:5232" \
    -v "$PWD/tests/stack/radicale.conf:/config/config:ro,Z" \
    "$RADICALE_IMAGE" >/dev/null
  node tests/stack/wait-greeting.mjs imap "$IMAP_UPSTREAM"
  node tests/stack/wait-greeting.mjs http "$DAV_UPSTREAM"
  start_proxy imap "$IMAP_PORT" "$IMAP_UPSTREAM"
  start_proxy dav "$DAV_PORT" "$DAV_UPSTREAM"
  start_smtp
  echo "$layout" >"$STATE/layout"
  echo "stack up ($layout): imap :$IMAP_PORT smtp :$SMTP_PORT dav :$DAV_PORT"
}

stop_imap() { stop_pid_file "$STATE/imap-proxy.pid"; echo "imap stopped"; }

start_imap() {
  start_proxy imap "$IMAP_PORT" "$IMAP_UPSTREAM"
  echo "imap started"
}

stop_dav() { stop_pid_file "$STATE/dav-proxy.pid"; echo "dav stopped"; }

start_dav() {
  start_proxy dav "$DAV_PORT" "$DAV_UPSTREAM"
  echo "dav started"
}

case "${1:-}" in
  up) up "${2:-slash}" ;;
  down) down; echo "stack down" ;;
  stop-imap) stop_imap ;;
  start-imap) start_imap ;;
  stop-smtp) stop_smtp ;;
  start-smtp) start_smtp; echo "smtp started" ;;
  stop-dav) stop_dav ;;
  start-dav) start_dav ;;
  *) echo "usage: $0 up [slash|dot] | down | stop-imap | start-imap | stop-smtp | start-smtp | stop-dav | start-dav" >&2; exit 2 ;;
esac
