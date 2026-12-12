# 6. The backend owns the offline copy

Status: accepted. Supersedes [ADR 4](0004-offline-first-storage.md) for message data; the outbox of composed messages stays in the browser.

## Context
ADR 4 kept the lists and bodies you opened in the browser's IndexedDB. That covered only what was looked at before, had no search, and had nothing for calendars and contacts. The project promise is that the app works offline.

## Decision
The backend keeps a full copy of every account in the data directory: a SQLite database (with full-text search) and the raw messages, plus calendars and contacts. Reads fall back to that copy when the mail or DAV server cannot be reached, and changes made meanwhile wait in a backend outbox. The design is in [offline-sync.md](../design/offline-sync.md). The browser no longer stores mail: opening the app deletes the old `messages` store from IndexedDB. Only the outbox of messages composed without a connection stays in IndexedDB.

## Consequences
- Mail content on disk lives in the data directory (file mode 0600), not in the browser profile. Full-disk encryption is the protection, as for the account file.
- The PWA needs the local backend to show mail. Without it, the app shell opens and the list shows the error.
- One code path for reading, searching and offline changes, shared by the PWA and the desktop app.
