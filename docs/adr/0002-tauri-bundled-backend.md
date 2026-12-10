# 2. Desktop app: Tauri shell that spawns the bundled backend

Status: accepted. CI builds the desktop bundle and smoke-tests it under WebKitGTK, the engine Tauri uses (`tests/desktop/run-desktop-smoke.sh`, job `desktop-webkit-smoke`). A release workflow exists; no version has been published yet.

## Context
A desktop build should reuse the web app instead of reimplementing mail handling in Rust.

## Decision
`src-tauri/` is a thin Rust shell. It starts a bundled Node binary running `server/index.js`
on a free loopback port chosen at launch (`scripts/bundle-backend.sh` builds the bundle),
then points the webview at it. No well-known port is hard-coded, so it cannot collide with
other local services. The webview has a strict content security policy. The page can call only a short, pinned list of shell commands (save and open downloads, folder picker, relaunch, window actions, spell check); see [SECURITY.md](../../SECURITY.md).

## Consequences
- The desktop app and web app share all mail logic and tests.
- The bundle is large because it ships Node and its dependencies.
- Packaging depends on the build machine's Node and libraries.
