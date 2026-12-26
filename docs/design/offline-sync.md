# Full offline: a local copy of all mail, calendars and contacts

Status: design. Asked for by the owner on 2026-12-10: "full offline support,
and it should by default download and sync all historic data", for IMAP,
CalDAV and CardDAV.

## What exists today, and why it is not enough

- Mail: the browser keeps (IndexedDB, `src/lib/offlineQueue.ts`) the message
  lists the user opened and the bodies of the messages the user opened. There
  is no sync of folders, no history, no attachments unless opened, no search.
- Calendar and contacts: nothing is stored. Offline, they are empty.
- The mission of the project (AGENTS.md) says "must work offline". Today it
  works for what was looked at before, not for what was not.

## Goals

1. By default **everything** is copied to the computer: every folder of every
   account with all history and all attachments, every calendar event, every
   contact. It is kept up to date in the background.
2. Offline, the app is fully usable for reading, searching, and for changes
   (flags, move, delete, drafts, send, calendar and contact edits). Changes are
   queued and applied when the server is reachable again.
3. Online, the app is faster too, because lists and messages come from the
   local copy.
4. The user sees what is going on: how much is copied, what is waiting, what
   failed. Scope and storage are configurable; the default is "everything".

Non-goals (first version): encryption of the local copy beyond the data
directory's file modes, sharing the copy between machines, POP3, JMAP.

## Where the copy lives

The desktop app and the PWA both talk to the local Node backend
(`server/`, 127.0.0.1). The backend owns the copy; the browser's IndexedDB
cache is kept only until the backend copy covers it (then removed).

- `DATA_DIR/offline/<account-id>/store.sqlite` (`node:sqlite`, built into
  Node 22, including FTS5; WAL mode) holds the metadata and the queues.
- `DATA_DIR/offline/<account-id>/mail/<folder-id>/<uid>.eml` holds the raw
  message exactly as the server delivered it (written to a temp file and
  renamed; file mode 0600). Raw messages are the source of truth: parsing is
  the same code path as today (`mailparser` on demand), so PGP, invitations,
  attachments and HTML behave as they do now. A PGP-encrypted mail stays
  encrypted on disk; it is decrypted on read, never stored decrypted.
- Calendars and contacts: rows in the same database (the `.ics` / `.vcf` text
  with href and etag).

Why not IndexedDB or a pure JSON file: size (hundreds of thousands of
messages), indexes, transactions and crash safety. Why not Maildir only:
flags, folder state and queues need a database anyway.

### Tables (sketch)

| Table | Content |
|---|---|
| `folders` | path, delimiter, special use, `uidvalidity`, `uidnext`, `highestmodseq`, sync state and counters, `sync` on/off |
| `messages` | folder, uid, flags, internal date, size, message-id, subject, from, to, cc, snippet, has-attachment, thread keys, `raw_path` (or null until the body is copied) |
| `search` | FTS5 over subject, from, to, text of the body (filled when the body is there) |
| `outbox` | queued changes in order: kind, target, payload, attempts, last error |
| `events`, `contacts` | collection, href, etag, text; `collections` with ctag / sync-token |
| `meta` | schema version, account, last full check |

## Sync engine (IMAP)

One dedicated sync connection per account, separate from the pool that serves
the UI, so a long first copy never blocks a click.

First copy of a folder, newest first, in resumable steps:

1. `LIST`, then per folder `STATUS`/`SELECT`: remember `UIDVALIDITY`,
   `UIDNEXT`, `HIGHESTMODSEQ`.
2. **Metadata pass:** `FETCH` envelope, flags, size, internal date, body
   structure in batches (for example 500 UIDs). The list is complete and
   usable after this pass, even before bodies are there.
3. **Body pass:** `FETCH BODY.PEEK[]` (does not set `\Seen`) in small batches
   with a byte budget, newest first; each message is written to a temp file
   and renamed, then its row is updated in one transaction. A cursor per folder
   makes it resumable after a restart or a lost connection.
4. Throttling: one fetch at a time, a pause between batches that grows when the
   server is slow, and a per-account bandwidth ceiling (default off).

Keeping up to date:

- IDLE (already used by `/api/idle`) or a poll wakes an incremental pass:
  new UIDs above `UIDNEXT`; flag changes via `CHANGEDSINCE <modseq>` when the
  server has CONDSTORE; expunged messages via QRESYNC `VANISHED` or, without
  it, a UID comparison against `UID SEARCH ALL`.
- `UIDVALIDITY` changed: the folder's copy is dropped and copied again.
- Moves and deletes done in the app update the local row at once (see below).

## Read path

- List, search, message, attachments, headers: the route answers from the copy
  when the folder has been through its metadata pass and (for bodies) the
  message is there; otherwise it asks the server and stores the answer.
- Offline (the server cannot be reached): the same answers from the copy, with
  `offline: true` so the UI can say "reading the offline copy".
- Search: FTS5 over the stored text, so offline search covers the body too.
  Before the body pass is done, search falls back to the server when online.
- Opening a message no longer decides whether it is stored; it only marks it
  read (queued if offline).

## Write path (offline changes)

Every change is applied to the local copy first and appended to `outbox` in
one transaction; the UI shows it immediately.

- Replayed in order when the server is reachable, each step idempotent:
  flag add/remove, move (uses `COPYUID` to learn the new UID, so the local row
  follows), delete (to Trash as today), draft save (APPEND), send (the queue
  that exists today for SMTP, unified here), folder create/rename/delete.
- Folder steps keep the names the server has at that point: the copy shows the new name at once, the queued steps carry the old and the new name, so a message change queued before a rename still addresses the old folder. A refused create or rename is undone in the copy.
- A step the server refuses (message gone, permission) is marked failed with
  the reason, shown in the status area, and rolled back locally; it never blocks
  the steps behind it that do not depend on it.
- Conflicts: the server wins for flags set elsewhere in the meantime (the change
  is re-applied only if the flag is still different); a message that moved
  elsewhere is followed by `Message-ID` search.

## Calendars and contacts

- `PROPFIND` for the collections; per collection use the sync token
  (`sync-collection`, RFC 6578) when offered, else compare `getctag` and the
  ETags of a multiget. Events and contacts are stored as text with href and
  etag.
- Offline edits go to `outbox` with `If-Match` on the stored ETag. A `412`
  (changed elsewhere) keeps the local edit as a copy and tells the user; a
  deleted-elsewhere object is restored only if the user chooses so.
- Invitations: Accept/Maybe/Decline already send a reply mail; offline, the
  mail waits in the outbox and the calendar copy is changed at once.

## The user's view

- Preferences > Offline: scope (Everything / last 12 months / last 3 months),
  which folders (all by default), "Sync now" and "Pause", storage used with a
  per-account breakdown, a button to remove the local copy of one account.
- A quiet status line in the header bar while copying ("Copying 12 400 of
  81 200 messages") and a clear state when everything is copied; offline: the
  banner says what works offline. A failed queue entry has a visible place
  (a list under Preferences > Offline and a notice in the pane it concerns).
- Nothing visible is inert: a setting appears only when it works.

## Limits and failure handling

- Disk: the copy needs about the size of the mailbox. Before the first copy the
  app asks the server for the folder sizes and shows the estimate; below a
  free-space floor (default 2 GB) the copy pauses and says so.
- A message larger than a limit (default 100 MB) is stored without its body
  until opened online.
- Crash safety: temp file + rename, one transaction per batch. On start, once
  a day and after a failed run (not on every sync: on a large mailbox that is
  most of the CPU the backend uses) the engine checks and repairs, in a worker
  thread so that the server answers meanwhile: rows without a file are re-queued, files without rows are
  removed. A database that fails its integrity check is moved aside and
  rebuilt from the server (the outbox is exported first and re-read).
  Body sizes are kept in the database, so progress does not read every file.
- Everything is bounded: batch sizes, memory, the number of parallel
  operations, the FTS text per message.
- All parsers keep the existing guarantees (linear time, size limits).

## Security

The copy is private data on the user's disk, like the account file. Files and
the database are created 0600 inside the data directory (already 0700); nothing
is sent anywhere; the local API still needs the token. The copy is **not**
encrypted by Leoposta; full-disk encryption is the answer for that, and the
settings page says so. Removing an account removes its copy.

## Tests

- Unit: batch planner, cursor resume, QRESYNC/CONDSTORE response handling,
  UID reuse after `UIDVALIDITY` change, outbox ordering and idempotency, the
  store's repair, FTS queries, quota and low-disk pause, linear-time checks.
- Server tests with the fake IMAP client for every branch, including
  connection loss in the middle of a batch.
- Real stack (Dovecot, Radicale, SMTP sink; slash and dot layouts, pwa and
  desktop): seed a few hundred mails across folders, wait for "everything is
  copied", then stop the IMAP container and prove that list, read, search,
  attachments, calendar and contacts all work; make changes offline, start the
  container, and prove on the server that every change arrived once, in order.
  Also: a second client deletes and flags while the app runs; UIDVALIDITY
  change; kill and restart the backend in the middle of the first copy.

## Packages (each a pull request through the full gate)

1. **Store and engine, read-only:** schema, files, first copy and incremental
   pass for one account, status API, no behaviour change in the UI yet.
2. **Read path and offline reading:** lists, messages, attachments and search
   from the copy; the "reading the offline copy" state; removal of the
   IndexedDB message cache.
3. **Offline changes for mail:** outbox for flags, move, delete, drafts, send.
4. **Calendars and contacts:** store, sync, offline edits.
5. **Preferences > Offline and the status line:** scope, folders, storage,
   pause, failed entries. (The status API of package 1 lets a minimal status
   appear with package 1.)

## Decided defaults (from the request)

Everything is copied by default: all folders, all history, attachments
included. The user can narrow it, not the other way round by surprise.
