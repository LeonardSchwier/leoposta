# 4. Offline cache and outbox in IndexedDB

Status: accepted, to be superseded. The browser-side cache described here is what exists today. A full local copy owned by the backend (SQLite plus raw messages, a sync engine, an outbox for offline changes, calendars and contacts) is designed in `docs/design/offline-sync.md` and tracked in the ROADMAP; when it ships, a new ADR will replace this one and the IndexedDB message cache will be removed.

## Context
The app should list and read recent mail and accept new mail without a connection, and
installing it should feel like a native client.

## Decision
A service worker (vite-plugin-pwa) caches the app shell and never caches `/api` calls
(`NetworkOnly`). Message summaries and bodies are cached in IndexedDB (`leoposta-queue`
database, `messages` store), and composed messages go to an `outbox` store when sending
fails ([offlineQueue.ts](../../src/lib/offlineQueue.ts)). Tests use `fake-indexeddb`.

## Consequences
- Mail content is stored in the browser profile in plain form; clearing site data removes it.
- The outbox is per browser, not on the server. Each queued message records its account, so a flush after switching accounts sends it from the right one.
- Cache invalidation is simple (replace on fetch) but not conflict-aware.
