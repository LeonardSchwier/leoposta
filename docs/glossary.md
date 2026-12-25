# Glossary

| Term | Meaning |
|------|---------|
| Account | One IMAP/SMTP mailbox configuration. Several can exist; the `x-account` header picks one per request (an address that is not printable ASCII travels as `u8:` plus its percent-encoding, see `src/lib/accountHeader.ts`). |
| API token | Shared secret for the `/api` routes. The desktop app sends it in the `x-leoposta-token` header; a browser exchanges it once for a session cookie. See [ADR 0003](adr/0003-api-token.md). |
| Backend | The Node.js/Express server in `server/`. Speaks IMAP/SMTP, serves the built app. |
| Data directory | Where the backend keeps JSON state and PGP keys (`LEOPOSTA_DATA_DIR`; default `~/.local/share/leoposta`, or `server/` for an older checkout that already keeps its state there; `/data` in the container). |
| `dist/` | Output of `npm run build`: the static PWA served by the backend. |
| Fixture mailbox | The fictional mailbox served by `scripts/dummy/imap.cjs` for the legacy fast e2e tests. The README screenshots come from `tests/desktop/screenshots.sh`, which seeds a fictional mailbox, calendar and address book on the e2e stack. |
| Leoforma | The shared design-token package `@leonardschwier/leoforma`; tokens appear as `--ds-*` CSS variables. |
| Outbox | IndexedDB queue of messages composed offline, sent when the connection returns. |
| PWA | Progressive web app: installable, with a service worker that caches the app shell. |
| Rule | A user-defined filter (conditions and actions) evaluated by `server/lib/rules.js`. |
| Scheduled send | A message stored by the backend and sent at a chosen time by a 30-second timer. |
| Tauri shell | The Rust desktop wrapper in `src-tauri/` that starts the backend and shows the app in a webview. |
