# Architecture

Leoposta is a mail client in two parts: a Svelte single-page app (PWA) and a small
Node.js backend that talks IMAP/SMTP on its behalf. Browsers cannot open IMAP or SMTP
sockets, so the backend is not optional. The same two parts ship in three ways:
a dev setup, a [container image](docs/running-in-a-container.md), and a Tauri desktop app.

## Layout

| Path | What lives there |
|------|------------------|
| `src/` | Frontend: `components/` (Svelte 5), `store/` (state), `api/` (typed fetch client), `lib/` (helpers such as `sanitizeHtml.ts`, `mailto.ts`, `offlineQueue.ts`, `calendarView.ts`), `styles/` (design tokens, GNOME overrides), `__tests__/` (Vitest) |
| `server/` | Backend: `index.js` (wiring), `routes/` (one file per API area), `lib/` (IMAP pools, auth, PGP, rules, sanitising, state), `*.test.js` (node:test) |
| `src-tauri/` | Desktop shell (Rust) that starts the bundled backend on a free loopback port; its few commands (save and open downloads, folder picker, relaunch, window actions, spell check) are listed in `src-tauri/build.rs` and pinned by a test |
| `tests/e2e-real/` | The main end-to-end suite: Playwright drives the real UI against real Dovecot, Radicale and an SMTP sink in containers (`tests/stack/`), for the PWA and the desktop build and for two folder layouts |
| `tests/e2e/` | Fast legacy journeys against a local fictional IMAP server |
| `tests/desktop/` | WebKitGTK smoke test of the desktop bundle, and the README screenshots (`screenshots.sh`) |
| `scripts/` | `dummy/imap.cjs` (test IMAP server), `bundle-backend.sh` (desktop bundle), `container-smoke.sh` (image check) |
| `Dockerfile` | Container image definition |
| `docs/` | [Index](docs/README.md), [features](docs/features.md), [API reference](docs/api.md), [decision records](docs/adr), [design documents](docs/design), [glossary](docs/glossary.md) |
| `.github/` | CI, image and release workflows, Dependabot, templates |

## Components

```mermaid
flowchart LR
  subgraph Client
    UI[Svelte UI<br/>src/components] --> Store[Store<br/>src/store]
    Store --> API[API client<br/>src/api]
    Store <--> IDB[(IndexedDB<br/>outbox)]
    SW[Service worker<br/>PWA shell cache]
  end
  subgraph Server["Node.js backend (server/)"]
    Auth[Token check<br/>lib/auth.js] --> Routes[Routes<br/>routes/*.js]
    Routes --> IMAP[IMAP pools<br/>lib/imap.js]
    Routes --> Rules[Rules, PGP, invitations, outbound scrub<br/>lib/*]
    Routes --> DAV[CalDAV and CardDAV<br/>lib/dav.js, lib/davcache.js]
    Routes --> Data[(Data dir<br/>JSON files, PGP keys)]
    Static[Static files<br/>dist/]
  end
  API -- "HTTP + session cookie or x-leoposta-token" --> Auth
  IMAP -- IMAP --> Mailbox[(Mail provider)]
  Routes -- SMTP --> Mailbox
  DAV -- "HTTP (CalDAV, CardDAV)" --> Dav[(Calendar and contacts server)]
  UI -. "page load" .-> Static
  Tauri[Tauri shell<br/>src-tauri] -. "spawns on a free loopback port" .-> Server
```

## Data flow: reading and sending mail

1. The browser loads the built app from the backend's static `dist/` folder (or from
   Vite in development). The service worker caches the app shell.
2. The UI asks the store for a folder; the store calls the API client, which sends
   `GET /api/messages` with the session cookie (desktop app: the `x-leoposta-token` header) and an `x-account` header
   that selects the account ([API reference](docs/api.md)).
3. The backend checks the cookie or token in constant time ([auth.js](server/lib/auth.js)),
   resolves the account, reuses a pooled IMAP connection and returns message summaries.
4. Opening a message fetches the body. The frontend sanitises the HTML before rendering
   ([sanitizeHtml.ts](src/lib/sanitizeHtml.ts), an allow-list); the page's Content-Security-Policy
   is the second layer. Remote images stay blocked until allowed. The threat model is in
   [SECURITY.md](SECURITY.md).
5. The backend copy (`DATA_DIR/offline`) serves lists and messages when the mail server cannot be reached.
6. Sending posts to `/api/send`; the backend scrubs outbound HTML ([sanitize.js](server/lib/sanitize.js)). Offline, the message waits in the IndexedDB outbox
   and is sent when the connection returns. Scheduled mails are stored by the backend
   (`scheduled.json`) and sent by a 30-second timer. Every send is recorded before SMTP starts
   ([deliveries.js](server/lib/deliveries.js)), so a lost answer or a crash does not send it twice; see
   [send reliability](docs/design/send-reliability.md).
7. `GET /api/idle` is a server-sent-event stream that pushes new-mail notices.

## Desktop shell integration and layout

The page does not depend on the desktop shell. `startPlatform` ([shell.ts](src/lib/shell.ts)) reads the
appearance payload that the Tauri shell puts in `window.__LEOPOSTA_SHELL__` (updates arrive through
`window.__leopostaShellUpdate`). The part that Leoforma defines (colour scheme, accent, contrast, motion,
fonts, window buttons and state) is checked and applied by `@leonardschwier/leoforma`; the fields only
Leoposta uses (`platform`, `desktop`, `accentRgb`, `titlebarActions`, `overlayScrolling`,
`windowControls`) are checked beside it, and a payload without `platform` is rejected. The result is a set
of `data-*` attributes on `<html>` that select the GNOME or macOS skin ([styles/](src/styles)).
`public/boot.js` sets the first of them before the app loads. In a browser, media queries take the place
of the payload. Window actions go back to the shell through the `window_action` command.

Each pane has its own header bar ([HeaderBar.svelte](src/components/HeaderBar.svelte)): folders, message
list and reading pane. Calendar, Contacts and Tasks have one header bar. The window buttons show only at
the outer edges of the window, and a header bar moves the window when you drag its empty space.

[layout.ts](src/lib/layout.ts) selects the layout from the window width divided by the shell's text scale.
Above 860 there are three panes. From 500 to 860 the folder pane is an overlay over the list and the
message. Below 500 there is one pane at a time, and the message actions are a bar at the bottom.

## Calendar and contacts

The backend speaks CalDAV and CardDAV to the server named in the account (`davUrl`) and
keeps a short-lived cache ([davcache.js](server/lib/davcache.js)). The browser holds no
calendar or contact data of its own today.

## Persistence and secrets

All backend state is JSON plus PGP key files in one data directory
(`LEOPOSTA_DATA_DIR`; default `~/.local/share/leoposta`, or `server/` when an older checkout already keeps its state there). The directory is mode 0700; files are git-ignored and written with mode
0600. Passwords can come from environment variables instead. The full table is in the
[README](README.md#credentials).

## Offline

**Backend copy (first part built).** Per account the backend keeps a local copy in
`DATA_DIR/offline/<account id>/`: `store.sqlite` (SQLite with FTS5: folders, message rows,
search text) and `mail/<folder>/<uid>.eml` (the raw message, mode 0600). The sync engine
([`server/lib/offline/`](server/lib/offline)) runs on its own IMAP connection, copies
metadata first and then bodies newest first with `BODY.PEEK[]` reads that never set
`\Seen`, follows new, changed and expunged mail, re-copies a folder when its `UIDVALIDITY`
changes and resumes after a lost connection. Robustness: on every run the database is checked (`PRAGMA quick_check`); a damaged or unreadable one is moved to `store.sqlite.corrupt-<time>` and rebuilt from the server, after the waiting changes were read out of it. Below 2 GB of free disk space (`LEOPOSTA_OFFLINE_MIN_FREE_BYTES`) the copy of message bodies pauses, the status says `paused: "low-disk"`, and the app shows it. Setting `LEOPOSTA_OFFLINE_MAX_KBPS` caps the speed of the body copy (default: no cap). On a server with CONDSTORE, a run asks for the folder's mod-sequence and fetches only the flags that changed since the last run (none if it did not move); without it, all flags are compared. Status: `GET /api/offline/status` ([API](docs/api.md)). Reading: when the IMAP connection
fails for a network reason, the list, a message, its headers, attachments, folders and search
are answered from this copy (`offline: true`, [`read.js`](server/lib/offline/read.js)); the
list entry and the message view come from the same functions as the online answers
([`messageEntry.js`](server/lib/messageEntry.js), [`messageView.js`](server/lib/messageView.js)),
so both look the same. Search uses SQLite FTS5 over subject, sender, recipients and the text of
every copied body. The app shows "Offline — showing the copy on this computer". While the server
is reachable, the app still reads from the server. Changes: flag changes, moves and deletes made while the server cannot be reached change the copy at once and
go into an ordered outbox table with the `UIDVALIDITY` of their folder
([`outbox.js`](server/lib/offline/outbox.js)). A run replays the outbox before it refreshes the copy, through the
same functions the routes use ([`mailOps.js`](server/lib/mailOps.js)): in order, each once; a message that
is gone fails a flag change and satisfies a move or delete; a change refused by the server, or made under another
`UIDVALIDITY` (its uid could name another message), is kept as failed with its reason and does not block
the ones behind it. Drafts and sending offline still use the browser's outbox. Calendars and contacts: after the mail, the same run copies every calendar, event, address book and contact
([`davSync.js`](server/lib/offline/davSync.js), independent of the mail result): the object lists are compared by ETag, only
changed objects are fetched (`multiget`), objects and collections that are gone on the server are removed. When the
CalDAV/CardDAV server cannot be reached the four read routes answer from this copy (`offline: true`; events are expanded
for the asked range by the same code as online). Creating, changing and deleting an event or a contact offline changes the copy at once and queues the change in the same
outbox ([`davOps.js`](server/lib/offline/davOps.js)); the replay runs before the DAV copy is refreshed and sends a create with
`If-None-Match: *` and a change or delete with `If-Match` on the stored ETag. A change made elsewhere meanwhile (`412`) or an
object deleted elsewhere keeps the edit as a separate copy under a new UID and reports it; a delete of something already
gone counts as done. The app learns about progress through `GET /api/offline/events` (a server-sent stream read with the token header): the header bar shows "Copying mail: n of m" or the number of changes that wait, and Preferences > Offline lists every account with what is copied, what waits, what failed and why.

**Browser side.** The service worker keeps the app shell, and IndexedDB keeps only the outbox
of messages composed without a connection ([ADR 6](docs/adr/0006-backend-owned-offline-copy.md)).
The old message cache is deleted when the app opens. The design is in `docs/design/offline-sync.md`.

## Decisions

See [docs/adr](docs/adr): why a separate backend, how the desktop app runs it, the
token scheme, offline-first storage and the container image design.
