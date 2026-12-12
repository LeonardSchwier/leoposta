# 4. Offline cache and outbox in IndexedDB

Status: superseded by [ADR 6](0006-backend-owned-offline-copy.md) for message data. The IndexedDB message cache described here has been removed; the outbox store is still in use.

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
