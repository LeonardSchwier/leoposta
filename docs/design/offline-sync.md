# Full offline: a local copy of all mail, calendars and contacts

Status: design. Asked for by the owner on 2026-12-10: "full offline support,
and it should by default download and sync all historic data", for IMAP,
CalDAV and CardDAV.

## Before the backend copy

- Mail: the browser keeps (IndexedDB, `src/lib/offlineQueue.ts`) the message
  lists the user opened and the bodies of the messages the user opened. There
  is no sync of folders, no history, no attachments unless opened, no search.
- Calendar and contacts: nothing is stored. Offline, they are empty.
- The mission of the project (AGENTS.md) says "must work offline". At that point it
  works for what was looked at before, not for what was not.

## Original goals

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
message cache has been removed. IndexedDB still holds unsent outgoing mail.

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
   and renamed, then its row is updated in one transaction. The missing body list
   makes it resumable after a restart or a lost connection.
4. An optional per-account bandwidth ceiling paces body batches. A periodic
   sync checks for changes. QRESYNC or a UID comparison detects removals.
   A changed UIDVALIDITY triggers a fresh copy.

## Read and write paths

The backend asks the server first. Connection failures can fall back to the
copy. The app needs the backend even to read previously opened mail. FTS5
indexes up to 200,000 characters of extracted text per message.

The backend queues offline changes. A move removes the source row and the
destination appears after sync. Replay uses folder, UID and UIDVALIDITY where
available. It does not follow a moved message by Message-ID. A missing message
finishes a move or delete and fails a flag change. Failed changes are listed
in Preferences. A refused folder create or rename has a local rollback.

A queued draft appears in Drafts after APPEND. A successful APPEND is recorded
before retrying replacement cleanup. A lost acknowledgement can still leave
delivery uncertain. The browser and backend have separate send queues.

## Calendars, tasks and contacts

The copy compares listed ETags and fetches changes with multiget. Conditional
replay can save an edit as a separate copy when a remote item was changed or
deleted. Invitation responses require live servers.

A queued create that finds an object at its name (HTTP 412) reads that object
first. It is done when the object has the same UID and holds every property of
the queued one (time stamps and time zone definitions aside), so a create whose
answer was lost is not doubled. A move to another calendar is done only when the
object holds exactly those properties, because a property removed during the
move must not come back. When ours was edited after the lost answer, it replaces
the object only if that one equals what was first queued, time stamps aside.
An object with another UID keeps the name and ours is stored under the name made
from the hash of its UID. An object with the same UID and other content stays,
and ours is saved as a separate copy that the failed list names.

Limit: a server that adds its own properties (`X-` lines, for example) or
rewrites values makes our own create look changed once it was edited again, or
moved. That gives a second copy. Such a line cannot be told from one somebody
else added, so it is never overwritten.

When the object cannot be read, the change stays queued, as do later changes to
the same name. After five failed reads ours is saved as a separate copy and
listed as failed. If the server refuses the copy too, the change is listed as
failed and kept until it is dismissed. The sync does not replace or remove an
object in the copy while a change to it is queued or kept that way.

An offline move is a create in the target and a delete of the source. The delete
is bound to the create (`waitsFor`, stored with the queued delete) and runs only
after the create has reported success: written, already there, or saved as a
copy on the server. A later edit of the moved event passes the binding on to the
newer create. While the create is held, the source shows in the copy again. When
the create is refused, fails, or was dismissed, the delete fails, the source
stays on the server and in the copy, and the failed list says so. A delete of
the source that arrives while the create is queued is queued behind it, also
when the server can be reached by then.
Only the create of the latest move from a source decides about it: a new move,
queued or done with the server reachable, takes over from earlier ones, so a
failed entry that was not dismissed blocks nothing. A further delete of a source
whose delete is already queued is answered as queued.

A copy that has listed the collections of a kind and found none answers with an
empty list while the server cannot be reached. A copy that never listed them
passes on the connection error.

## The user's view

- Preferences > Offline: scope (Everything / last 12 months / last 3 months),
  which folders (all by default), "Sync now" and "Pause", storage used with a
  per-account breakdown. Removing an account removes its copy.
- A quiet status line in the header bar while copying ("Copying 12 400 of
  81 200 messages") and a clear state when everything is copied; offline: the
  banner says what works offline. A failed queue entry has a visible place
  (a list under Preferences > Offline and a notice in the pane it concerns).
- Nothing visible is inert: a setting appears only when it works.

## Limits and failure handling

- Disk: the copy needs about the size of the mailbox. The estimate uses the sizes of messages listed so far. Below a
  free-space floor (default 2 GB) the copy pauses and says so.
- A message larger than a limit (default 100 MB) is stored without its body. Opening it online does not raise the sync limit.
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
