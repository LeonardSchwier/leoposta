# ROADMAP

Open work for **leoposta**. `AGENTS.md` and `PROGRESS.md` point here for "what's
still to build" — treat this file as the source of truth for product scope and
update it as each item lands.

> Legend: `[ ]` open · `[~]` in progress · `[x]` done
> Dates are 2026 (year omitted when obvious).

## Now (P0 — feature gaps, agreed 2026-11-06)

- [x] **Multi-account support** (shipped 2026-11-07)
  - `server/lib/state.js`: `accounts[]` + `active_account_id`, migration from
    legacy single-object store, `getAccount` / `getActiveAccount` /
    `resolveAccount(req)` (reads `x-account` header, falls back to first).
  - `server/lib/imap.js`: per-account IMAP pools + SMTP transporters keyed
    by account id; `createImapClient(acct)` exported.
  - `server/routes/account.js`: `GET/POST /api/accounts` + `PUT/DELETE
    /api/accounts/:email` CRUD and legacy `/api/account` shim.
  - `server/routes/{mail,send,idle}.js` rewritten to `resolveAccount(req)`
    + `getPoolFor(acct)`.
  - `src/api/index.ts`: `AccountAPI` (list/add/update/remove) +
    `setActiveAccountEmail()` sets the `x-account` header on every request.
  - `src/store/index.ts`: `setAccounts` / `setActiveAccount` /
    `getActiveAccount`; account mutations in the store keep the header in
    sync automatically.
  - `src/components/Settings.svelte`: Accounts tab — list, add, edit,
    remove; switching sets the active account and re-syncs the header.
  - Env passwords (`LEOPOSTA_IMAP_PASS`, `LEOPOSTA_SMTP_PASS`) apply to the
    first account only and are never persisted.

- [x] **Email signature** (user-requested, 2026-11-06) — shipped earlier.
  - `src/lib/signature.ts` (13 tests passing), `Compose.svelte` seeds new
    compose + reply/reply-all/forward, `Settings.svelte` exposes
    enable/text/position, `account.signature` persists on the backend
    (`POST /api/account`), and `normalizeAccount` in `store/index.ts`
    fills in defaults for older saved accounts.

## Next (P1 — in-flight or near-term)

- [x] **Formatted paste in Compose and replies**. Keep pasted formatting, offer
  Markdown conversion and preserve both message parts across draft and queue
  edits. Verified against Dovecot for draft, scheduled and Undo Send edits, and
  against GnuPG for a signed and encrypted mail; editing a mail that waits in
  the offline queue is covered by component tests only. See [the design](docs/design/formatted-paste.md).

- [x] **Ask where to save attachments** (desktop): Download opens "Save
  Attachment" with the folder (Downloads first), "Choose Folder…" (native
  GTK folder chooser, `pick_folder`) and "Remember this folder and don't
  ask again"; Preferences > Downloads turns asking back on or resets the
  folder. The browser keeps its own download prompt.
- [x] **Calendar invitations in mail** — spec `docs/design/calendar-invitations.md`.
  Invitation card above the body: Accept / Maybe / Decline send an iTIP
  REPLY to the organizer (saved to Sent) and keep the answer in the
  calendar copy; Add to Calendar / Update in Calendar; a cancellation
  removes the copy. Default calendar and default address book per account
  (Preferences > account), used by new events, imports, invitations and
  new contacts.
- [x] **"Updated, restart" banner** — spec `docs/design/update-banner.md`.
  Desktop: Restart into the version the nightly update installed (shell
  command `relaunch`), Later waits for the next one. Browser: Reload when a
  new service worker is waiting.
- [x] **Reading pane: Cc/Bcc line; date and time format** that follows this computer by default and can be set in Preferences > Date & Time (Deutsch, English, Français, …); one module (`src/lib/dateFormat.ts`) for the list, the reading pane, Compose, Outbox, Scheduled, quotes and invitations.
- [x] **Calendar year view** (year-planner style): Year next to Month and Week; 12 month columns by 31 day rows, weekends tinted, event titles in the day cells, a day creates an event, an event opens for editing.
- [x] **Spell and grammar check** (German, English)
  - [x] Spell check while writing (subject, message, signature), switch and
    language (automatic / Deutsch / English) in Preferences > Writing. Browser:
    the browser's own checker. Desktop: the shell enables WebKitGTK's checker
    (`set_spellcheck`) with the system's Hunspell dictionaries; German needs
    `hunspell-de`.
  - [x] Grammar: optional, off by default, own switch and port in
    Preferences > General. LanguageTool on 127.0.0.1 only (fixed host, port
    1024-65535, no redirects, never the public service); the backend proxies
    `POST /api/grammar/check` (text only, 20000 characters, 5 s). Hints list
    under the message in Compose (on leaving the field and on "Check
    grammar"), never blocks sending; a stopped server is said once. Hints
    do not apply fixes yet and the check is not live while typing.
- [x] **Mail attack surface audit (2026-12-10)**: `mailto:` is parsed in the app (recipients, subject, body only; no `attach=`), never handed to `xdg-open`; the invitation reply only goes to one plain address and has a one-line subject; "Open" on a saved file refuses program-like types and shows why; saved files never get the execute bit. Checked and unchanged: HTML sanitiser + CSP, attachment serving (`sandbox`, `nosniff`), `gpg` calls (fixed arguments, data on stdin), no server request built from mail data, PDF.js 6.5 has no eval path.
- [x] **Preferences as sidebar + cards**: General (date & time, writing, sending, inbox sync, downloads), Accounts (accounts, servers, defaults, signature, PGP), Privacy & Safety, Rules; each block is a card, switches sit on the right.
- [ ] **Full offline** (P0; spec `docs/design/offline-sync.md`): a local copy of
  all mail (every folder, all history, attachments), calendars and contacts,
  kept up to date, readable and searchable offline, with offline changes
  queued and replayed. Today only opened lists and mails are cached.
  - [x] 1. Store and sync engine (read-only)
  - [x] 2. Read path from the copy when the mail server cannot be reached (list, message, headers, attachments, folders, search)
  - [x] 3. Offline changes for mail (outbox): flags, move, delete; drafts and send still use the browser's outbox
  - [x] 3b. Folder create, rename and delete through the backend outbox (`folder-create`, `folder-rename`, `folder-delete`; applied to the copy at once, undone in the copy if the server refuses)
  - [x] 3c. Save Draft through the backend outbox (`draft-save`: APPEND, then the replaced draft is removed if UIDVALIDITY is unchanged). The draft shows in Drafts after it reached the server, not before
  - [x] 3d. Send through the backend outbox when neither the SMTP nor the IMAP server can be reached (`send`: the whole message with its Message-ID and date; sent and filed in Sent once the server is back; a refusal is listed with its reason; a failure after the connection was made is never sent again). Scheduled and undo-send mail were already kept by the backend (`scheduled.json`, retries up to 24 h). Still open: the browser's IndexedDB outbox stays for the case that the backend itself cannot be reached (a remote backend, no network), together with its Unsent panel; sends are retried on the next sync (every 5 minutes, or Sync now), scheduled sends are listed in the Scheduled panel (see below); queued sends of the backend outbox are listed in the Outbox
  - [x] 4a. Calendars and contacts: copy and read offline
  - [x] 4b. Calendars and contacts: offline edits (events, contacts) with `If-Match`; a conflict keeps the edit as a copy. Imports still need the server
  - [x] 5. Preferences > Offline and the status line: progress per account, calendars and contacts, changes that wait or failed (with the reason, Dismiss), Sync now. Pause, a bandwidth limit and the scope are separate items below
  - [x] 6. The IndexedDB message cache is gone (the old store is deleted on open); reading falls back to the backend copy (ADR 6)
  - [x] 7a. Hardening: a damaged database is moved aside and rebuilt (waiting changes are rescued); the copy of bodies pauses below 2 GB free disk space (`LEOPOSTA_OFFLINE_MIN_FREE_BYTES`) and says so
  - [x] 7b. Bandwidth ceiling (`LEOPOSTA_OFFLINE_MAX_KBPS`) and the CONDSTORE flag pass (changed-since); removed messages were found by comparing UIDs (one UID SEARCH per folder); see 9b for QRESYNC
  - [x] 8a. Pause and Resume per account in Preferences > Offline (`POST /api/offline/pause`, survives a restart): a paused account downloads nothing (no new mail, calendars or contacts), changes made offline are still sent, "Sync now" is disabled while paused.
  - [x] 8. Storage: Preferences > Offline shows the disk space used per account (mail, search index and lists, calendars and contacts; per folder), the size of the mailbox on the server as the estimate while the copy is incomplete, and how many messages over the 100 MB per-message limit are kept without their body. There is no per-account size limit: the spec only sets the per-message limit and the free-disk floor
  - [x] 8b. A change the server refuses shows a toast in the app at once, with the reason and an "Open Offline preferences" button (once per failure, not again after a restart of the pane)
  - [x] 9. Scope and folder choice per account in Preferences > Offline (Everything / last 12 months / last 3 months; every folder ticked by default, INBOX always copied; `POST /api/offline/scope`, `scope.json`): the backend filters the folder list and the UID SEARCH (`SINCE`), and removes from the copy what falls outside the choice. Default unchanged.
  - [x] 9b. QRESYNC where the server has it (`createImapClient(acct, { qresync: true })` for the offline client): a pass over a folder selects it with UIDVALIDITY and HIGHESTMODSEQ, takes removals from `VANISHED` and flag changes from the SELECT, and fetches only UIDs above the highest known; falls back to the full UID comparison when the server lacks QRESYNC, the message count does not match afterwards, or the last full comparison is over 24 hours old. Tested with a fake server (`sync.qresync.test.js`) and against the real Dovecot of the e2e stack. Not done: using the same mechanism for the time window of the scope item (it needs the full list) and the live IDLE path.
- [ ] **Native look (GNOME, then macOS)** — spec `docs/design/native-ui.md`,
  plan `docs/plans/native-ui-phase2.md`.
  - [x] Phase 1: platform detection, GNOME tokens, header bars, window
    chrome (#27).
  - [x] Phase 2, package 1: sidebar and list rows in the libadwaita style,
    symbolic icons instead of emoji (Adwaita + GNOME Icon Development Kit).
  - [x] Phase 2, package 2: primary menu (Preferences, Keyboard Shortcuts,
    About with version and build commit), Preferences dialog look.
  - [x] Phase 2, package 3: toasts with Undo (moves come back on the
    server), offline banner, status pages for empty states.
  - [x] Phase 2, package 5a: reading-pane toolbar with icons and tooltips,
    More menu, Show Headers with the Received route.
  - [x] Unsubscribe banner for newsletters (`docs/design/unsubscribe.md`).
  - [x] Undo Send (`docs/design/undo-send.md`).
  - [x] macOS, step 2 only (token layer, `src/styles/macos.css`): NSColor
    light/dark values, HIG system colors, accent colors (unverified values),
    system font stack, 13 px base, native-style focus ring, `--color-*`
    aliases mapped. Browsers and the PWA on macOS get it now; contrast
    guarded by `macosContrast.test.ts`, e2e with `?platform=macos`.
  - [ ] macOS, still open and needs a real Mac: measuring the accent colors
    and sidebar fallback, `appearance_macos.rs` (NSColor/NSUserDefaults
    payload), overlay title bar and traffic lights, vibrancy, native menus,
    macOS-specific layout (sidebar 28 pt rows, selection as accent fill),
    SVG icon set in SF style, dmg build, comparison with Mail.app. The shell
    payload accepts only the GNOME accent names, so a macOS accent from the
    shell falls back to `blue` until that lands.
  - [ ] Popovers; per-pane header bars and adaptive layout; preferences as
    sidebar + cards; README screenshots (fictional data).
- [x] **Privacy & Safety** (after FairEmail's features of the same names,
  each switchable) — spec `docs/design/privacy-safety.md`.
  - [x] Tracking protection (pixels never load, tracking parameters removed
    from links, "N trackers blocked") and link protection (Open Link dialog
    with the real host, mismatch/IDN/IP/user-info/http warnings and the
    final target of known redirectors).
  - [x] Authentication warnings: verified shield and failure banner from
    the receiving server's Authentication-Results (a header the sender
    wrote never shows "verified"), display names with another address.
  - [x] Simplified view (safe message rendering): HTML mail in the app's
    own typography, hidden text removed, layout tables flattened, data
    tables kept; "Show Original Formatting" per message.
- [x] **Attachments on compose** — done 2026-11-07.
  - `src/lib/attachments.ts`: `encodeBase64` (chunked, browser + Node ≥ 18),
    `fileToAttachment`, `AttachmentTooLargeError` with `MAX_ATTACHMENT_BYTES`
    of 25 MiB (~33.3 MB base64, under the 35 MB JSON ceiling on
    `POST /api/send`).
  - `Compose.svelte`: file picker drives `attachments` state via
    `fileToAttachment`, shows chips in the footer with a remove button,
    sends `{ ..., attachments }` in the JSON body, and persists them into
    the offline queue when sending fails while offline.
  - `src/lib/offlineQueue.ts`: `QueuedMessage.attachments` carries the
    base64 through IndexedDB; `flushQueue` includes it in the retry payload.
  - `server/routes/send.js`: `sendScheduledMessage` now forwards
    `msg.attachments` (previously dropped on flush).
  - Accept (verified 2026-11-07): `npx vitest run` → 45 pass / 0 fail
    (8 new: attachments); `npm run test:server` → 11 pass (new:
    "scheduled send with attachments persists the attachments on disk").
- [x] **Design-system restyle** — trigger met 2026-11-06 (see D1, this file).
  `LeonardSchwier/design-system` is the same repo as
  `LeonardSchwier/leoforma` (identical git refs; published as
  `@leonardschwier/leoforma`). v0.2.0 is installed (release-asset
  tarball, `.npmrc` allow-remote), `src/main.ts` imports `fonts.css` +
  `tokens.css`, and `src/app.css` maps 26 CSS custom properties onto
  `--ds-*` tokens. Preact components are NOT adopted: this is a Svelte
  app and the standing rule below (line 262) says keep Svelte components
  local and map new colours to `--ds-*` tokens, never to raw hex.
- [x] **Virtualised list** — done 2026-11-07. Pure windowing helper
  in `src/lib/virtualList.ts` (`computeVirtualRange` + 8 unit tests)
  applied to `MessageList.svelte`; two spacer divs size the window
  above/below the rendered slice.
- [x] **Offline mail cache** — done 2026-11-07.
  - `src/lib/offlineQueue.ts`: new `messages` object store (keyed
    `folder:id`) alongside the existing `outbox` store. API:
    `putMessageCache`, `getMessageCache`, `cacheFolderList` (upsert +
    prune stale rows for the folder), `cachedMessagesForFolder`,
    `clearMessageCache(folder?)`, `cacheKey`.
  - `src/App.svelte`:
    - `loadMessages` writes the fetched list to the cache on success and
      **falls back to `cachedMessagesForFolder`** on API failure,
      setting an `offlineServing` flag + an "Offline — showing N cached
      message(s)" banner.
    - `handleSelectMessage` caches the full message on success and
      **restores it from the cache** when the API is unreachable (only
      for messages previously opened, which is the meaningful case).
    - `handleOnline` re-synchronises the active folder when
      `offlineServing` is set.
  - New dependency: `fake-indexeddb@6.2.7` (dev, Apache-2.0) for the
    cache unit tests.
  - `src/__tests__/offlineCache.test.ts` (8 tests): key format,
    full-message round-trip, list upsert, pruning of stale rows,
    per-folder scoping, single-folder clear, full clear.
  - Accept (verified 2026-11-07): `npx vitest run` → 61 pass / 0 fail
    (8 new); `npx tsc --noEmit` clean; `npx vite build` clean.
- [x] **Filter / rules** — done 2026-11-07.
  - `server/lib/rules.js` (`matchRule` + `applyRules`, 18 tests):
    pure rule engine — `when` (list of
    `{field,operator,value}` AND'd) + `do` (`flag` / `move` / `label`).
    Operators: contains, not_contains, equals, not_equals, starts_with,
    ends_with, regex (invalid regex is a no-match, not a crash).
  - `server/lib/state.js`: `state.rules` persisted to `rules.json`
    (`saveRules()`), loaded on boot, `{ mode: 0o600 }`.
  - `server/routes/rules.js` (new): `GET /api/rules` + `PUT /api/rules`
    (replace the full list). Registered in `server/index.js` after
    mailRoutes.
  - `server/routes/mail.js`: `GET /api/messages` and `GET /api/search`
    now wrap their results in `applyRules(messages, state.rules)` before
    sending — the first matching enabled rule wins; disabled rules are
    skipped; a match that fails every condition is a no-op.
  - `src/lib/rules.ts`: `Rule` / `RuleCondition` / `RuleAction` types +
    `RULE_FIELDS` / `RULE_OPERATORS` / `RULE_ACTIONS` metadata +
    `describeRule()`.
  - `Settings.svelte`: new **Rules** tab (alongside Account). Each rule
    card: enable toggle, one or more condition rows (field / operator /
    value), an action row (flag / move / label), add-condition and
    remove buttons. `Save rules` → `PUT /api/rules`.
  - Accept (verified 2026-11-07): `npx vitest run` → 53 pass / 0 fail;
    `node --test server/lib/rules.test.js` → 18 pass; `npx tsc --noEmit`
    clean; `npx vite build` clean.
- [x] **DAV: timeout tuning, multiget retry, response cache, calendar multi-select** — done 2026-11-09. Design: `docs/design/dav-cache-cal-multiselect.md`.
  - `server/lib/dav.js`: `DAV_READ_TIMEOUT_MS` (120 s) / `DAV_WRITE_TIMEOUT_MS` (30 s), method-driven `timeoutForMethod()`, and `multigetWithRetry()` — on a DAV timeout the href batch is halved and retried (`maxBatch 500` → `minBatch 50`).
  - `server/lib/davcache.js` (new): TTL cache (`createCache(maxEntries)`), `get`/`set` (sliding), `invalidate` (exact key), `invalidatePrefix` (account-scoped). `server/lib/state.js` owns `state.davCache` + `invalidateAccountDavCache(acctId)`.
  - `server/routes/carddav.js`: `/contacts/calendars` (keyed `calendars|<acct>`) and `/contacts?book=` (keyed `contacts|<acct>|<book>`) are now cache-served; the multiget loop is replaced by `multigetWithRetry`; PUT/DELETE/import invalidate the account's cache.
  - `server/routes/calendar.js`: `/calendar/events` (keyed `events|<acct>|<cal>|<start>|<end>`) is cache-served; PUT/DELETE/import invalidate.
  - `src/lib/calSelection.ts` (new) + `src/__tests__/calSelection.test.ts` (9 tests): `defaultSelection` / `loadSelection` / `saveSelection` / `isCalSelected` over an injectable `Storage` — default-all on first load, persist subset, drop unknown uris, keep a deliberate empty selection, never auto-add new calendars.
  - `src/components/Calendar.svelte`: `currentCal` (single) → `selectedCals` (multi, `localStorage`-persisted). Calendar list is now checkboxes with **All / None** quick actions; `loadEvents()` is `Promise.allSettled` over the selected uris with uid-dedupe and a partial-failure banner; create/save/delete/import target the **first selected** calendar (shown in the editor as "Target calendar: <name>").
  - Accept (verified 2026-11-09): `node --test 'server/**/*.test.js' 'server/*.test.js'` → 103 pass / 0 fail; `npx vitest run` → 75 pass / 0 fail (10 files); `npm run typecheck` clean; `npm run build` clean (PWA generated).
- [x] **Recipient autocomplete (To/Cc/Bcc + Calendar attendees) + Compose modal restyle** — done 2026-11-09.
  - `src/lib/contacts.ts` (new): `createContactsCache({ fetcher })` — shared cardbook fetcher + matcher; 8 unit tests.
  - `src/components/RecipientAutocomplete.svelte` (new): shared flat-string autocomplete (debounced, keyboard-nav, `bind:value`); 5 mount tests (incl. parent-driven value re-render).
  - `src/components/Calendar.svelte`: attendees `<input>` → `<RecipientAutocomplete bind:value={fAttendees}>`; 3 new integration tests.
  - `src/components/Compose.svelte`: full rewrite — `.modal-back` + `.modal.compose` centered card (Contacts pattern), To/Cc/Bcc use `RecipientAutocomplete` (flat-string model, `parseRecipients` on send), local autocomplete (~140 lines) deleted; `.compose-window` rules replaced with `.modal-back`/`.modal.compose` CSS; Escape dismiss + focus-trap + Ctrl/⌘+Enter preserved; initial focus on To input.
  - `vitest.config.ts`: added `svelte({ hot: false })` plugin + `resolve.conditions: ['browser']` for Vitest 5 Svelte 5 `mount()` support.
  - Accept (verified 2026-11-09): `npx vitest run` → 96 pass / 0 fail (14 files); `npm run typecheck` clean; `npx vite build` clean; `node --test server/*.test.js` → 32 pass / 0 fail; `node --test 'server/**/*.test.js'` → 109 pass / 0 fail.
- [x] **Autocomplete for To/CC/BCC from contacts** (AGENTS.md core feature checklist) — shipped with the entry above.
- [x] **Inbox auto-refresh (sync mode)** — done 2026-11-09.
  - `src/refresh.ts` (new): `isTypingFocused()` guard; `startRefresh(mode, onTick, idleUrl?)` SSE/timer controller + `stopRefresh()`; `loadPersistedRefreshMode()` / `saveRefreshMode()` over an injectable `Storage`; `runRefreshTick(onTick)` applies the typing-focus guard; `RefreshMode` union `'instant' | '5m' | '15m' | '60m' | 'off'`.
  - 19 unit tests across `src/__tests__/focusGuard.test.ts` (7) + `refreshController.test.ts` (8) + `refreshStore.test.ts` (4).
  - `src/store/index.ts`: `refreshInterval: RefreshMode` (default `'instant'`) in `State`; `setRefreshInterval(mode)` updates store + persists; `bootstrapRefreshMode()` restores saved mode.
  - `src/components/Settings.svelte`: "Inbox sync" section with `<select onchange={onRefreshIntervalChange}>` mapping 5 modes; Svelte-5 `onchange` syntax.
  - `src/App.svelte`: a `store.subscribe` in `onMount` and `setAppMode` call `syncRefresh()` (keyed on `refreshInterval` + `activeAccountId` + `appMode`, calls `startRefresh`/`stopRefresh`); `bootstrapRefreshMode()` in `onMount`.
  - Accept (verified 2026-11-09): `npx vitest run` → 115 pass / 0 fail (17 files); `npm run typecheck` clean; `npm run build` clean (PWA generated); `node --test 'server/**/*.test.js' 'server/*.test.js'` → 109 pass / 0 fail.

## Review run 2026-11-10 (no open item; review mode, unattended)

- [x] **CI never ran the server tests; scheduled mail could be sent twice; `/api/status` was open** — done 2026-11-10. Design: `docs/design/review-2026-11-10-ci-scheduler-status.md`; plan: `docs/plans/review-2026-11-10-ci-scheduler-status.md`.
  - `package.json`: `test:server` is now `node --test "server/**/*.test.js"` (it was `node --test server`, which on Node 22 ran `server/index.js` as one trivial test, so CI and `npm run check` skipped all server tests). Guard: `src/__tests__/serverTestScript.test.ts`.
  - `server/routes/send.js`: `processScheduledMessages(send = sendScheduledMessage)` keeps an in-memory `inFlight` set so a send slower than the 30 s tick is not dispatched again. Tests: `server/scheduler.test.js` (3).
  - `server/index.js`: `GET /api/status` moved behind `requireToken`; only `/api/health` is open. Test in `server/server.test.js`.
  - Accept (verified 2026-11-10, Node 22.23): baseline `npm run test:server` → `# tests 1`; after: `npm run test:server` → 114 pass / 0 fail; `npx vitest run` → 119 pass / 0 fail (18 files); `npm run typecheck` clean; `npm run build` clean. Without the three source changes all 6 behaviour tests fail (2 script guard, 3 scheduler, 1 status); a seventh new test (synchronous throw) covers a path that already worked.
  - Not run: `npm run test:e2e` (the sandbox proxy refuses the Playwright browser download). Open: `/api/idle` still writes its own `Access-Control-Allow-Origin: *` (behind the token; low risk).

## Review run 2026-11-11 (no open item; review mode, unattended)

- [x] **SSE disconnect leaked IMAP sessions; `/api/idle` wildcard CORS; HTML stack-trace errors; unlock without throttling** — done 2026-11-11. Design: `docs/design/review-2026-11-11-idle-leak-cors-unlock.md`; plan: `docs/plans/review-2026-11-11-idle-leak-cors-unlock.md`.
  - `server/routes/idle.js`: `createIdleRouter({ createClient, resolve, heartbeatMs })`; the `res` close handler is registered before the first await and aborts a pending connect/lock; idempotent `teardown()` releases the lock and logs out; a failed connect logs out its client; the handler-level `Access-Control-Allow-Origin: *` is removed. Tests: `server/idle.test.js` (6).
  - `server/lib/errors.js` + `server/index.js`: one `apiErrorHandler` (413 `too_large`, 400 `invalid_json`, 403 `origin_not_allowed`, 404 `not_found`, other 4xx `bad_request`, generic 500 `internal_error`; no stack traces). Tests: `server/cors.test.js` (5).
  - `server/lib/throttle.js` + `server/routes/pgp.js`: `POST /api/pgp/unlock` allows 5 attempts per 60 s window (counted before the decrypt), then 429 `too_many_attempts` + `Retry-After`; a success resets. Tests: `server/lib/throttle.test.js` (5), route test in `server/server.test.js`.
  - Accept (verified 2026-11-11, Node 22.23.4): baseline `npm run test:server` → 114 pass, `npx vitest run` → 119 pass; after: `npm run test:server` → 131 pass / 0 fail; `npx vitest run` → 119 pass (18 files); `npm run typecheck` clean; `npm run build` clean. On the old code the new behaviour tests fail (idle leak 3 of 4 original race tests, wildcard CORS, 403/400/500 JSON, 429).
  - Not run: `npm run test:e2e` (the sandbox proxy refuses the Playwright browser download). Still open: `?token=` on idle and attachment GETs may reach logs (needs an EventSource ticket scheme, a design change).

## Review run 2026-11-12 (no open item; review mode, unattended)

- [x] **Delete destroyed mail (permanent expunge in every folder); failed moves reported success; a failed COPY could be followed by an expunge** — done 2026-11-12. Design: `docs/design/review-2026-11-12-delete-to-trash.md`; plan: `docs/plans/review-2026-11-12-delete-to-trash.md`. Ranked first by two independent judge reviews (opus, sonnet) out of six candidates; they split on "no Trash mailbox": create `Trash` (chosen) versus a 409.
  - `server/lib/removal.js` (new): `findTrashPath` (`\Trash` flag, else a mailbox called `Trash`; never a `\Noselect` one), `moveChecked` (checks every ImapFlow result; COPY, check, then remove the original when MOVE is not advertised), `removeMessage` (move to Trash, create it when absent, permanent only when the mailbox the server selected, `lock.path`, is exactly the Trash path), `parseUid`, `MailActionError`.
  - `server/routes/mail.js`: `DELETE /api/message/:id` and `POST /api/message/:id/move` use them, answer a refusal as a 500 JSON value out of `pool.run` (so the shared IMAP client is not logged out) and reject a non-integer id with 400. `toTrash` is ignored. Response is `{ success: true, trashed, folder }` for delete.
  - Accept (verified 2026-11-12, Node 22.23.4): baseline `npm run test:server` → 131 pass, `npx vitest run` → 119 pass, typecheck and build clean; after: `npm run test:server` → 150 pass / 0 fail (19 new in `server/removal.test.js`, route snapshot unchanged); `npx vitest run` → 119 pass (18 files); `npm run typecheck` clean; `npm run build` clean. Against the old `mail.js` 18 of the 19 new tests fail (the remaining one is the "move still works" control). An independent opus review of the first version found a Medium (comparing the raw folder name instead of the selected mailbox path; fixed, with a namespace-prefix test) and a `\Noselect` Trash candidate (fixed).
  - Not run: `npm run test:e2e` (the sandbox proxy refuses the Playwright browser download); the e2e dummy IMAP server supports no MOVE, COPY or EXPUNGE and no e2e test deletes, so e2e coverage of delete is unchanged. The fake client follows ImapFlow 1.7.8's return shapes and path normalization but not IMAP4rev2 capability folding or UIDPLUS, and no real IMAP server was available.
  - Still open (found in this review, ranked): (1) **received-attachment download is broken at every layer**: `MessageView.svelte` links `/api/attachment/:id?name=` (no such route, no token), the route reads `part.pipe`/`part.filename` from ImapFlow's `{ meta, content }` result and passes no `uid: true`, attachment ids are filenames or an undefined `partSequence` rather than IMAP part numbers, the list walker reads `struct.parts`/`struct.filename` (ImapFlow uses `childNodes`, `dispositionParameters`) so no paperclip shows, and `Content-Disposition` percent-encodes the filename; (2) the sidebar and `App.svelte` hard-code `Trash`/`Archive`, so on a server whose trash is `Deleted Items` the in-app Trash view does not show the mail that Delete just moved; (3) no confirmation, undo or Empty Trash for a delete inside Trash; (4) `GET /api/message/:id` fetches every UID of the mailbox on each open; (5) with TLS off, ImapFlow and nodemailer use opportunistic STARTTLS (strippable); (6) `server/lib/dav.js` falls back to plaintext `dav.example.com:443` with the IMAP credentials when no DAV is configured; (7) a saved DAV URL or user cannot be cleared in Settings; (8) folder names are not URL-encoded in `MailAPI` query strings; (9) without UIDPLUS (and not IMAP4rev2) ImapFlow's `messageDelete` sends a plain `EXPUNGE` that also removes other clients' `\Deleted`-flagged messages (pre-existing; still true for a delete inside Trash and the no-MOVE path); (10) bad input such as a non-string `folder`, or a missing mailbox, still makes `pool.run` log the shared IMAP client out and retry, and each Delete costs one extra `LIST`.

## Review run 2026-11-13 (no open item; review mode, unattended)

- [x] **Starring and read state never worked against a real ImapFlow** — done 2026-11-13. Design: `docs/design/review-2026-11-13-message-flags.md`.
  - `server/routes/mail.js` called `client.messageFlags(...)`, which ImapFlow does not have (`typeof new ImapFlow(...).messageFlags` is `undefined`; it has `messageFlagsAdd` / `messageFlagsRemove`). `POST /api/message/:id/flags` therefore answered 500, and the TypeError thrown inside `pool.run` logged the shared IMAP client out each time; opening a message never marked it read (the error was swallowed).
  - `server/lib/address.js` `normalizeFlags` took `Object.keys()` of anything that is not an array, but ImapFlow's `flags` is a `Set<string>`, so the list and the message always carried no flags: every message looked unread and unstarred.
  - Fix: `normalizeFlags` reads a Set; `server/lib/flags.js` (`parseFlagList`, `changeFlags`) drives `messageFlagsAdd/Remove` by UID, validates the UID, flag names and folder before touching IMAP, and answers a refusal (`false`) as a 500 JSON value out of `pool.run` so the connection is kept.
  - Tests: `server/mailroutes.test.js` (fake client following ImapFlow 1.7.8) and `server/lib/address.test.js`; 11 new in the first commit (7 fail on the old code, 4 are guards), 3 more after review (flag names the UI and common servers use are accepted; a refused removal after an applied addition reports the failure; a non-string folder is a 400).
  - Known limit: with both `add` and `remove`, a refused removal after a successful addition answers 500 although half the change was applied; the UI keeps its old flags until the next list load. A flag the server cannot store (not in PERMANENTFLAGS, or `\Recent`) is reported as "refused" as well.
- [x] **Received-attachment download, first slice** — done 2026-11-13. Design: `docs/design/review-2026-11-13-received-attachments.md`; plan: `docs/plans/review-2026-11-13-received-attachments.md`. This is item (1) of the 2026-11-12 "Still open" list.
  - `server/lib/attachments.js` (new): attachment ids are the index into mailparser's `attachments` (no collisions, and the same parse as the opened message, so they match the attachments it shows); `bodyStructureAttachments` reads ImapFlow's real body structure (`childNodes`, `dispositionParameters.filename`, `parameters.name`, `type`) for the list paperclip, with no download id (its count can differ from the opened message: it counts a named text part that mailparser treats as the body, and misses an unnamed inline `text/calendar` or image that mailparser lists); `contentDispositionHeader` (ASCII fallback + RFC 5987 `filename*`, no CR/LF, no path separators, no bidi controls, a lone surrogate no longer throws); `safeContentType`; `mergePgpAttachments`.
  - `server/routes/mail.js`: `GET /api/message/:id/attachment/:attachmentId?folder=` fetches the source by UID, parses it as a Buffer, and answers the bytes with `Content-Disposition: attachment`, `nosniff`, `Content-Security-Policy: sandbox`, `no-store`; 400 for a bad UID or folder, 404 `message_not_found` / `attachment_not_found` returned as values so the IMAP connection is kept. Only the fetch runs under the mailbox lock; parsing happens after, so a parser failure does not log the shared client out. `GET /api/message/:id` now parses the source as a Buffer (a UTF-8 string round trip corrupted 8bit bodies in other charsets) and lists attachments by index id.
  - `server/lib/auth.js`: `?token=` is accepted for `GET /api/idle` only; the client downloads through `apiFetch` (headers), so no token is in an attachment URL.
  - `src/lib/attachmentDownload.ts` (new; the saved Blob is always `application/octet-stream`, because a `blob:` URL has the app's origin), `src/api/index.ts` (`MailAPI.attachment` replaces the unused `attachmentUrl`), `MessageView.svelte` (the button uses it, is disabled for an entry without an id, shows an error), `src/store/index.ts` (`Attachment.id` optional). The old link `/api/attachment/:id?name=` pointed at a route that never existed.
  - Fixtures: `server/fixtures/imapflow-bodystructure.json` was generated by ImapFlow's own `parseBodystructure`, not written by hand.
  - Tests: 10 new route tests in `server/mailroutes.test.js` + the changed token test in `server/server.test.js` (all 11 fail on the old routes; the CR/LF header test was rewritten after review because its first version never produced a CR/LF, and a mutation that sends the raw name now fails it), 20 in `server/lib/attachments.test.js`, 13 in `src/__tests__/attachmentDownload.test.ts` (new module, so no old-code run). `server/routes.snapshot.json` changed for the renamed route parameter only. README and ADR 0003 no longer say attachment downloads accept `?token=`.
  - Review: two independent judges (opus, sonnet) read both commits: no Critical or High. Fixed after review: Blob type, the vacuous CR/LF test, lone surrogate and bidi controls in file names, parsing under the IMAP lock, stale README/ADR text, three flag tests. Left open (Low): a size cap before fetching a message (a download holds the whole message and every attachment in memory, roughly 3 to 4 times its size); `parseUid` has no 2^32-1 cap, so an absurd UID reaches the server as a BAD and logs the client out (pre-existing, now also reachable from the flags and attachment routes); the IndexedDB cache can hold old file-name ids whose button then answers "no longer on the server"; MessageView has no component test for its disabled and error states.
  - Accept (verified 2026-11-13, Node 22.23.4): baseline `npx vitest run` → 119 pass (18 files), `npm run test:server` → 150 pass, `npm run typecheck` and `npm run build` clean (there is no `lint` script); after: `npx vitest run` → 132 pass (19 files), `npm run test:server` → 194 pass / 0 fail, `npm run typecheck` clean, `npm run build` clean.
  - Not run: `npm run test:e2e` (the Playwright browser for this repo's pinned version is not installed in the sandbox); no real IMAP server was available, so the routes are tested against a fake that follows ImapFlow 1.7.8 and against its real body-structure parser, and a browser download was not exercised.
  - Still open from this slice: attachments of a PGP-decrypted message are listed without an id (button disabled); they need the decrypted bytes kept for the request. Streaming a single MIME part instead of the whole message is possible later.
  - Still open from the 2026-11-12 list, unchanged: (2) hard-coded `Trash`/`Archive` in the sidebar and `App.svelte`; (3) no confirmation, undo or Empty Trash; (4) `GET /api/message/:id` fetches every UID of the mailbox on each open (the flags and attachment routes now use `{ uid: true }`); (5) opportunistic STARTTLS with TLS off; (6) `dav.example.com` fallback with the IMAP credentials; (7) a saved DAV URL or user cannot be cleared; (8) folder names are not URL-encoded in `MailAPI` query strings; (9) plain `EXPUNGE` without UIDPLUS; (10) a thrown error inside `pool.run` (bad input, missing mailbox) logs the shared IMAP client out and retries.

## Review run 2026-11-15 (no open item; review mode, unattended)

Pull request #12 (the owner's QA branch, 199 files) was open and rewrites most of `server/` and `src/App.svelte`, so this run took a finding in files it barely touches and left the rest of the earlier "Still open" lists alone.

- [x] **A regex rule could freeze the whole server; `PUT /api/rules` stored anything** — done 2026-11-15. Design: `docs/design/review-2026-11-15-rules-regex-budget.md`; plan: `docs/plans/review-2026-11-15-rules-regex-budget.md`.
  - `server/lib/safeRegex.js` (new): rule regexes run in a reusable `node:vm` context with a 25 ms timeout (V8 aborts a backtracking regex there; no new dependency). A message that spent the budget is skipped for 5 minutes (keyed by pattern plus a digest of the text, so other mail is unaffected); regex conditions share a 250 ms CPU budget per 2 s window (calls under 1 ms are not charged); patterns are limited to 256 characters and the tested text to its first 100 000. Before: `(a+)+$` on a 31-character subject blocked the process for 10 to 65 s, and the subject is the sender's.
  - `server/lib/ruleSchema.js` (new) + `server/routes/rules.js`: `PUT /api/rules` accepts only the shape the Rules tab sends (at most 200 rules, 20 conditions, 500-character values, a regex that compiles), stores clean copies and answers 400 with a readable message otherwise. Rules saved earlier are tolerated (missing value, odd id, `enabled` as a truth value). Before: `[null]` or a numeric value was stored and made every later `GET /api/messages` answer 500.
  - `server/lib/rules.js` `matchRule`: a rule or condition that is not an object matches nothing, a non-string value is compared as text, a regex goes through `safeRegexTest`. #12's `runRulesOnNewMail` calls the same function.
  - Tests (new, 21): `server/lib/safeRegex.test.js` (8), `server/lib/rules.hardening.test.js` (4), `server/lib/ruleSchema.test.js` (5), `server/rulesroute.test.js` (4). Against the old code 3 of the 4 hardening tests fail (the catastrophic one after 65 s) and the route test fails; removing the window cap or going back to a pattern-wide skip fails the matching safeRegex tests (checked by mutation).
  - Review: two independent judges (opus: regex and sandbox soundness; sonnet: tests and UI compatibility) read the first version: no Critical. High (the 50 ms limit was per call, not per request: about 2 s for 200 tuned messages) and Medium (one crafted mail switched a rule off until restart; a GC pause could too) fixed with the window cap and the per-message skip; the legacy-rule tolerance, the false "documented in the Rules tab" claim and the missing normalisation route test were fixed as well.
  - Accept (verified 2026-11-15, Node 22.23.4): baseline on main 111b841: `npx vitest run` 152 pass (20 files), `npm run test:server` 218 pass, `npm run typecheck` and `npm run build` clean (there is no `lint` script); after: `npx vitest run` 152 pass, `npm run test:server` 239 pass / 0 fail, `npm run typecheck` clean, `npm run build` clean.
  - Not run: `npm run test:e2e` (no Playwright browser in the sandbox, and #12 reworks the e2e setup).
  - Still open: (a) the Rules tab shows a 400 in the banner at the top of the modal while Save is at the bottom, and its cards are not numbered although the message says "Rule 3, condition 2" (`Settings.svelte`, after #12); (b) `applyRules` still filters with `r.enabled`, so a `null` entry in a hand-edited `rules.json` throws there (#12 deletes that function); (c) the context menu (`ContextMenu.svelte`) has no `role="menu"`, no focus management and no arrow-key navigation, so a keyboard user who opens it with the Menu key cannot reach its items; (d) `computeVirtualRange` (`src/lib/virtualList.ts`) returns an empty window for a non-empty list when `scrollTop` is past the end (its test "clamps to totalItems" asserts only `endIndex`), a one-frame blank until the browser clamps the scroll; (e) `parseAddr` returns `"John <j@x.test>"` as the address for an unquoted display name (only reachable when ImapFlow gives a string `from`).

## Review run 2026-11-16 (no open item; review mode, unattended)

The older "Still open" lists above were checked against the current code before choosing: the STARTTLS guard, the `uid: true` fetches, folder-name encoding, the real Trash path and the DAV fallback are fixed on main; the items below are still open.

- [x] **A message written offline could be sent from the wrong account** — done 2026-11-16. Design: `docs/design/review-2026-11-16-outbox-account.md`; plan: `docs/plans/review-2026-11-16-outbox-account.md`.
  - `src/lib/offlineQueue.ts`: `QueuedMessage.account` (the account email), filled by `addQueuedMessage` from the active account at queue time; `doFlush` sends `x-account: <message.account>`. Before, the flush went out under whichever account was active when the network returned (`apiFetch` scopes every request to it), so switching accounts while offline, or reopening with another account remembered, sent the mail with the other address as From and filed it in the other Sent folder. `src/api/index.ts` exports `getActiveAccountEmail()`.
  - Tests: `src/__tests__/offlineOutbox.test.ts` (5 new; 4 fail on the old code, 1 guards the unchanged behaviour of an old message with no account), `server/server.test.js` (the server sends from the account named by `x-account` and refuses an unknown one with 400; a contract pin, it passes on the old code too).
  - Review: one independent opus read of the diff: no Critical or High. Applied: the test now really switches to a third account, the server test also checks `accountId`, the changelog says that a refused message stays in the outbox.
  - Accept (verified 2026-11-16, Node 22.23.4): baseline on main 4cc03e0: `npx vitest run` 359 pass (51 files), `node --test "server/**/*.test.js"` 420 pass / 1 fail (`server/starttls.test.js` "SMTP with TLS off refuses to authenticate when STARTTLS is missing": the sandbox has no IPv4-mapped IPv6 sockets, `connect EAFNOSUPPORT ::ffff:127.0.0.1`; the IMAP case of that file then hangs until killed; not caused by this change), `npm run typecheck` 0 errors, `npm run build` clean (there is no `lint` script). After: `npx vitest run` 364 pass (51 files, +5); `node --test` over every server test file except `starttls.test.js` 418 pass / 0 fail (`starttls.test.js` is untouched and fails and hangs exactly as in the baseline); `npm run typecheck` 0 errors; `npm run build` clean. The 4 new client tests fail on the old `offlineQueue.ts` (RED run before the fix).
  - Not run: `npm run test:e2e:real` (needs podman or docker; the sandbox has no container runtime) and the desktop smoke. There is no real-stack journey for the offline outbox yet.
  - Still open (found in this review): (1) a queued message that the server refuses (its account was removed or its address changed) stays in the outbox and is reported as failed on every reconnect; the UI has no way to discard or re-target it (`removeQueuedMessage` and `clearQueue` have no caller outside `offlineQueue.ts`); (2) started offline before the accounts load, no active account is known when a message is queued, so it keeps no account and goes out under the account active at flush time; (3) the offline message cache (`messages` store) is keyed `folder:id` without the account, so two accounts' INBOX rows and opened messages share keys; App only clears the leaving folder on an account switch, and scoping it needs the active email to be remembered locally before an offline start; (4) an account email with a character above U+00FF (an internationalised address) cannot be put in the `x-account` header (`new Headers()` throws), for the outbox and for the active-account header alike.

## Review run 2026-11-17 (no open item; review mode, unattended)

Two independent judges (opus, sonnet) were shown five candidates from the "Still open" lists above and both ranked the first one first.

- [x] **An account address with a non-Latin-1 character broke every API call** — done 2026-11-17. Design: `docs/design/review-2026-11-17-idn-account-header.md`; plan: `docs/plans/review-2026-11-17-idn-account-header.md`. This is item (4) of the 2026-11-16 "Still open" list.
  - Problem: the active account travels in the `x-account` header, a header value must be a ByteString, and `new Headers().set('x-account', 'łukasz@example.test')` throws (checked in Node: "value of 322 which is greater than 255"), so with such an account active no request could be made, the one that removes the account included. Latin-1 (`jörg@`) happened to work.
  - `src/lib/accountHeader.ts` (new): `accountHeaderValue` (printable ASCII unchanged, otherwise `u8:` + `encodeURIComponent`, also for an address that itself starts with `u8:`) and `accountHeaders`. Used by `src/api/index.ts`, `src/lib/offlineQueue.ts` (the flush encodes; the queued message keeps the raw address), `src/lib/pgp.ts` and two calls in `Settings.svelte`. A test fails when another source file names the header.
  - `server/lib/state.js`: `decodeAccountHeader` decodes only the `u8:` prefix (a `%` in a plain address is not an escape); `resolveAccount` uses it; a malformed or unknown value is "no account" (400), never `accounts[0]`.
  - Tests (new, 19): `src/__tests__/accountHeader.test.ts` (15), `server/lib/state.test.js` (3), `server/server.test.js` (1, real HTTP to `/api/send`). Against the old code 10 of the 15 client tests and 3 of the 4 server tests fail (the rest pin behaviour that must not change: plain values, unknown and damaged values, the source scan).
  - Review: one independent sonnet read of the diff: no Critical, no code defect rated High. Applied: an address starting with `u8:` is encoded, the design doc records the mixed-version cost (a new client against an old server) and the SSE fallback; the glossary names the encoding. Not applied: a lone surrogate still makes `encodeURIComponent` throw (malformed text), and a Settings behaviour test (the two call sites are covered by the source scan only).
  - Accept (verified 2026-11-17, Node 22.23.4): baseline on main 1c549ad: `npx vitest run` 364 pass (51 files), `node --test` over every server test file except `starttls.test.js` 418 pass (`starttls.test.js` fails and hangs in this sandbox, `EAFNOSUPPORT ::ffff:127.0.0.1`, unrelated), `npm run typecheck` 0 errors, `npm run build` clean (there is no `lint` script); after: `npx vitest run` 379 pass (52 files), the same server set 422 pass / 0 fail, `npm run typecheck` 0 errors, `npm run build` clean, `npm run check:redos` ok.
  - Not run: `npm run test:e2e:real` (needs podman or docker; none in the sandbox) and `tests/desktop/run-desktop-smoke.sh` (needs WebKitGTK), so there is no real-stack journey for an account with an internationalised address yet; AGENTS.md gates 1 and 3 are not met for this change. Open: add that journey (an account whose address is `erika@пример.test` and whose `imapUser` is the Dovecot test user, list the inbox, send, assert on the server).
  - Still open (found in this review): (a) `GET /api/idle?account=<unknown>` falls back to the first account (`resolveAccount`'s query branch), so the stream of a removed account shows another account's inbox; (b) `idle()` in `src/api/index.ts` appends `&account=` to a URL that has no `?` when the API token is empty; (c) the account form accepts any non-empty address and does not trim it, and `Headers` trims leading and trailing spaces, so such an address cannot be matched; (d) the same list as before: outbox without a way to discard a refused message, offline cache not scoped by account, `ContextMenu` without keyboard navigation, `computeVirtualRange` past the end, `parseAddr` with an unquoted display name.

## Review run 2026-11-18 (no open item; review mode, unattended)

Two independent judges (opus, sonnet) were shown five candidates from the "Still open" lists above and both ranked the offline cache first and said to bundle the small SSE fix as a separate commit. Their one disagreement (a `DB_VERSION` bump, opus, or none, sonnet) is decided in the design doc: no bump.

- [x] **The offline message cache mixed accounts** — done 2026-11-18. Design: `docs/design/review-2026-11-18-offline-cache-account.md`; plan: `docs/plans/review-2026-11-18-offline-cache-account.md`. This is part of item (d) of the 2026-11-17 "Still open" list ("offline cache not scoped by account").
  - Problem: one IndexedDB store for every account, keyed `${folder}:${id}`. The same folder and UID of two accounts collided, `cacheFolderList` deleted the other account's rows of that folder, the offline list showed another account's mail, a removed account's mail stayed on the device, and two overlapping list writes (read in one transaction, `clear()` and rewrite in another) dropped each other's rows.
  - `src/lib/offlineQueue.ts`: entries carry `account` and the key is `account\0folder:id`; `cacheScope()` (writes and clears: the active account, because that is the account requests are scoped to) and `cacheReadScope()` (reads: explicit, else active, else the account the browser remembered, so an offline PWA start still reads its own cache); every function takes an optional trailing account; with no account nothing is read or written; entries without `account` (pre-change) are never served and the next `cacheFolderList` deletes them (no `DB_VERSION` bump, the outbox store is untouched); `cacheFolderList` is one readwrite transaction deleting stale keys by key; new `clearAccountCache(email)`.
  - `src/App.svelte` captures the account before `loadMessages` and before opening a message and passes it (a slow answer is cached for the account it was asked for); the `clearMessageCache(leavingFolder)` on an account switch is gone (it ran after the switch and would have wiped the new account's folder). `src/components/Settings.svelte` calls `clearAccountCache` after a removal.
  - Tests (20 new in vitest): `src/__tests__/offlineCache.test.ts` (14 new: collisions, pruning, per-account lists, `clearMessageCache(folder)`, `clearAccountCache`, pre-change entries, no account, remembered account for reads only, explicit account, overlapping writes), `src/__tests__/offlineCacheWiring.test.ts` (6: an offline App start with two cached accounts shows the remembered account's list only; a list answered while the account list could not be fetched is not cached under the remembered account; source guards for the Settings removal, the removed switch clear and the account argument of every App call), the cache-key test changed to the new contract. Against the old source 20 of the 28 tests in the two files fail (verified by stashing `offlineQueue.ts`, `App.svelte`, `Settings.svelte`; the rest are the 8 tests that existed before or guard unchanged behaviour); a mutation that lets writes use the remembered account fails 2.
  - Review: one independent opus read of the diff: no Critical or High. Medium applied (writes used the remembered account while no account was active, so a list the server answered for its first account could be cached as the remembered account's); Low applied (`onabort` rejects instead of hanging).
- [x] **`GET /api/idle?account=<unknown>` answered for the first account; `MailAPI.idle()` built `?`-less URLs without a token** — done 2026-11-18, second commit. Items (a) and (b) of the 2026-11-17 "Still open" list.
  - `server/lib/state.js` `resolveAccount`: a `?account=` that names no account (or is not a string) is `null`, like an unknown `x-account` header; no hint still means the first account. `src/api/index.ts`: the account is joined with `?` or `&`. Tests: `server/lib/state.test.js` (3: unknown, known and header precedence, and the real route ends with "No account configured" without opening an IMAP session; 2 fail on the old code), `src/__tests__/idleUrl.test.ts` (3; the no-token case fails on the old code).
  - Judge note: (b) cannot happen in a build with a token (the server refuses a tokenless request), so it is a correctness tidy-up.
- Accept (verified 2026-11-18, Node 22.23.4): baseline on main 547fbf3: `npx vitest run` 379 pass (52 files), `node --test` over every server test file except `starttls.test.js` 422 pass (that file hangs in this sandbox, `EAFNOSUPPORT ::ffff:127.0.0.1`, unrelated), `npm run typecheck` 0 errors (3 warnings, as before), `npm run build` clean (there is no `lint` script), `npm run check:redos` ok; after: `npx vitest run` 402 pass (54 files), the same server set 425 pass / 0 fail, `npm run typecheck` 0 errors, `npm run build` clean, `npm run check:redos` ok.
- Not run: `npm run test:e2e:real` (needs podman or docker; none in the sandbox) and `tests/desktop/run-desktop-smoke.sh` (needs WebKitGTK), so AGENTS.md gates 1 and 3 are not met for this change; there is no real-stack journey for the offline cache yet (open: two accounts on Dovecot, read both, go offline, assert each account sees only its own mail). The Settings removal wiring is covered by a source-level guard only.
- Still open (found in this review): (a) **fixed in the second 2026-11-18 run, below**: `cacheFolderList` replaces a cached full message with the list row of the same key, so an opened message loses its offline body after the next list refresh (the 2026-11-12 list says the body cache is for offline reading; keep `full` entries and merge the row's flags); (b) a body request already in flight when its account is removed can still write one entry after `clearAccountCache`; (c) `cacheFolderList` reads every cached value to find stale keys (a key cursor is cheaper); (d) the rest of the 2026-11-17 list: outbox without a way to discard a refused message, `ContextMenu` without keyboard navigation, `computeVirtualRange` with a stale scroll position past the end (blank until the next scroll event), `parseAddr` with an unquoted display name, `Settings.svelte` looks up a newly added account by its untrimmed address.

## Review run 2026-11-18, second run (no open item; review mode, unattended)

`ROADMAP.md` had no open `[ ]` item. Two independent judges (opus, sonnet) were shown eight candidates from the "Still open" lists and both ranked the offline body loss first; each also found the offline list order bug. Their one disagreement (store an explicit list position on each entry, opus, or sort on the message date, sonnet) is decided in the design doc: sort on the date, the server's own order, no new field, works for entries already cached.

- [x] **An opened message lost its offline body at the next list refresh, and the offline list came back in the wrong order** — done 2026-11-18. Design: `docs/design/review-2026-11-18-offline-body-and-order.md`; plan: `docs/plans/review-2026-11-18-offline-body-and-order.md`. This is item (a) of the first 2026-11-18 run's "Still open" list.
  - Problem 1: `cacheFolderList` ran after every successful list fetch and `put` a body-less `full: false` row over every message of the list, replacing the `full: true` entry that opening the message had stored. Offline, `loadMessageBody` serves the cache only for a full entry, so a message the user had read showed "The message could not be loaded" after the next refresh (folder switch, background refresh, reconnect), usually minutes later.
  - Problem 2: `cachedMessagesForFolder` sorted on `fetchedAt`, which is the same for every row of one list call, so the order was IndexedDB's string key order (UIDs 98 to 102 came back as 100, 101, 102, 98, 99), oldest first, and a message the user opened jumped to the top. The server answers newest first. The old test sorted the ids before comparing, which hid it.
  - `src/lib/offlineQueue.ts`: inside the existing single readwrite transaction, a row over a stored full entry of the same account keeps the entry `full: true`; the row supplies the envelope (flags, subject, date, thread, snippet, even when empty, so a flag removed on the server is not restored) and the stored message supplies `body`, `bodyHtml`, `pgp`, `attachments`, `cc`, `bcc`, `headers` and every key the row lacks (`messageId`, `references`, `replyTo`). Stale ids are still deleted, so the cache stays bounded. The merge only happens when sender and date are unchanged (the cache has no UIDVALIDITY; a renumbered folder must not get an old body under a new envelope). `cachedMessagesForFolder` sorts on the date (newest first, unparsable last), then the numeric UID, then `fetchedAt`, and skips an entry whose message is not an object.
  - Tests (15 new in `src/__tests__/offlineCache.test.ts`, all in vitest): body, html, attachments (with the real shape: the list row's attachments have no `id`, so a download needs the stored ones), bcc, headers and ids survive a refresh, also repeated; fresh flags, subject and snippet win, an emptied flag list stays empty; a stale full entry, another folder and another account behave as before; a list row still replaces a list row; a stored full entry without a usable message is replaced, not thrown on; a renumbered UID does not get the old body; the order across the 98 to 102 boundary, with equal dates, with a missing or unparsable date, unchanged by opening a message later. Against the old source 7 of them fail. Mutation checks, each killed by at least one test: no merge, row spread over the stored message, attachments or bcc taken from the row, flags taken from the stored message, stale full entry kept, no sender and date guard, body not restored, sort on `fetchedAt`, UID compared as text, no non-object filter. One mutant survives by construction (dropping the account check in the merge: the key already contains the account).
  - Review: one independent opus read of the diff found two real defects in the first version, both fixed before the commit: the row's `attachments` (body structure, no `id`) replaced the full message's, so every attachment showed "Download is not available" offline, and the row's `bcc` replaced the full message's; and it asked for the UIDVALIDITY guard. Its test critique (the first attachment assertion used identical fixtures) is fixed with the real shapes.
- Accept (verified 2026-11-18, Node 22.23.4): baseline on main e53523b: `npx vitest run` 402 pass (54 files), `node --test` over every server test file except `starttls.test.js` 425 pass (that file hangs in this sandbox, unrelated), `npm run typecheck` 0 errors, `npm run build` clean; after: `npx vitest run` 417 pass (54 files), `npm run typecheck` 0 errors, `npm run build` clean, `npm run check:redos` ok; the server suite was run on the same code except the final edit of `offlineQueue.ts` and gives 425 pass / 0 fail (no server file changed).
- Not run: `npm run test:e2e:real` (needs podman or docker; none in the sandbox) and `tests/desktop/run-desktop-smoke.sh` (needs WebKitGTK), so AGENTS.md gates 1 and 3 are not met for this change. Open: a real-stack journey that opens a message, refreshes the folder, goes offline and reads the message (and checks the list order and an attachment download from the cache).
- Still open (found in this review, not taken): (a) an outbox message the server refuses has no way to be discarded or re-targeted in the UI; (b) `ContextMenu` has no keyboard navigation; (c) `cacheFolderList` reads every cached value to find stale keys (a key cursor is cheaper); (d) a body request in flight when its account is removed can still write one stray entry (never served); (e) an attachment of a cached message cannot be downloaded offline (needs the bytes, a design change); (f) `parseAddr` with a string `from` (not reachable today).

## Review run 2026-11-19 (no open item; review mode, unattended)

`ROADMAP.md` had no open `[ ]` item (the only open line is the owner's security audit, which needs an OS sandbox). Two independent judges (opus, sonnet) were shown six candidates from the "Still open" lists and both ranked the outbox first; the sonnet judge found that it was worse than listed (no flush at start-up) and both ranked the `ContextMenu` keyboard support second.

- [x] **Offline outbox: never sent at app start, invisible online, a refused message could not be seen or discarded** — done 2026-11-19. Design: `docs/design/review-2026-11-19-outbox.md`; plan: `docs/plans/review-2026-11-19-outbox.md`. This is item (a) of the second 2026-11-18 run's "Still open" list.
  - Problem: `flushQueue` had one caller, the window `online` event, so mail written offline and sent after reopening the app with the network already back stayed in IndexedDB unsent; the "N queued" badge was shown only offline; a message the server refused (account removed: `400 No account configured`) counted as `failed`, stayed queued, was retried and reported in a 3 s toast on every reconnect, and `removeQueuedMessage` / `clearQueue` had no caller.
  - `src/lib/offlineQueue.ts`: a failed attempt records `lastError` (server text, else `HTTP <status>`, else "Could not reach the server"; at most 300 characters) and `lastAttemptAt`; the flush re-reads each record just before sending (a discard during a flush is honoured) and the failure write only updates a record that still exists; `discardQueuedMessage`, `getQueuedMessage`; a message the server accepted but that could not be deleted afterwards gets `sentAt` and is never sent again (only the delete is retried). No `DB_VERSION` bump.
  - `src/App.svelte`: `drainOutbox()` (extracted from `handleOnline`, single-flight) also runs once at start-up when online and the accounts answered; the badge is a button shown whenever something is queued ("N unsent · Review" online, "N sending…" during a drain, the old "N queued · will send when online" offline) and opens the panel; the keyboard shortcuts of the message list are off while it is open; the failure toast points at the badge.
  - `src/components/Outbox.svelte` (new): "Unsent messages" dialog: subject, recipients, account, written time, attachment count and last error per message (all rendered as text), **Discard** (asks first), **Retry now** (disabled offline or while sending), Close/Escape/backdrop, Tab trap, focus kept inside when the focused row disappears, focus returned to the badge. Also fixed in this slice, separate commit: `computeVirtualRange` rendered an empty window for a scroll position past the end of a shorter list (a blank message list until the browser clamped the scroll); it now clamps `scrollTop`.
  - Tests (41 new in vitest): `src/__tests__/offlineOutbox.test.ts` (+12), `src/__tests__/outbox.test.ts` (19, jsdom mount), `src/__tests__/outboxWiring.test.ts` (8, the whole App with a faked backend: start-up send once and from the queued account, no send while offline and the old badge text, the unsent badge, panel, error text and discard, the "sending" state, one send when an `online` event arrives during the start-up send, shortcuts off, focus back to the badge), `src/__tests__/virtualList.test.ts` (+2). Against the old source 18 of the 22 runnable new tests fail and the 19 panel tests cannot run (no component); the rest guard behaviour that must not change. Mutation checks, each killed by at least one test: failure not recorded, no re-read before sending, a failure write that resurrects a discarded record, no start-up drain, badge only offline, shortcuts not blocked, badge hidden while sending, no confirmation before Discard, Escape reaching the app, no focus return, Retry allowed offline, no `QUEUE_CHANGED` listener, no Tab trap, `sentAt` ignored, focus not kept, focus taken from another dialog. Two mutants survive by construction: dropping the `draining` early return (`flushQueue` is single-flight, so a second drain joins the first and nothing observable changes) and dropping the disabled-button case of the focus check (jsdom moves focus off a disabled button on its own, a browser may not; the variant fails 4 of 6 runs here because of timing, the shipped code passed 6 of 6).
  - Review: one independent opus read of the diff: no Critical or High. Medium, applied: Escape and the Tab trap stopped working after Discard or a successful Retry (focus fell to the page; the handler is on the panel), and a message the server accepted but that could not be removed locally would have been re-sent at every launch (`sentAt`). Low, applied: the badge was hidden while a send hung (it now says "sending"), and a test that did not test its race (now gated). Low, not applied: the badge (z-index 200) can be clicked above Settings and the Calendar/Contacts modals, which stacks the panel on top of them (z-index 250); Ctrl+N and Ctrl+K still work while the panel is open and open their own layers above it.
  - Decisions: the two judges agreed (no tie-break needed); the UI is deliberately small (list, Discard, Retry) and editing or re-targeting a refused message is left open.
- Accept (verified 2026-11-19, Node 22.23.5): baseline on main 911bce2: `npx vitest run` 417 pass (54 files), `node --test` over every server test file except `starttls.test.js` 425 pass (that file hangs in this sandbox, unrelated), `npm run typecheck` 0 errors (3 warnings), `npm run build` clean; after: `npx vitest run` 458 pass (56 files), the same server set 425 pass / 0 fail (no server file changed), `npm run typecheck` 0 errors (3 warnings), `npm run build` clean, `npm run check:redos` ok.
- Not run: `npm run test:e2e:real` (needs podman or docker; none in the sandbox) and `tests/desktop/run-desktop-smoke.sh` (needs WebKitGTK), so AGENTS.md gates 1 and 3 are not met for this change; no real-stack journey covers it yet. Open: compose offline against the real stack, close and reopen online, assert the mail arrives once and the badge is gone; and a refused message (remove the account first) listed in the panel and discarded. The panel was only exercised in jsdom, not in a real browser.
- Still open (found in this review, not taken): (a) `ContextMenu.svelte` has no `role="menu"`, no focus management and no arrow-key navigation, and App's window handler also reacts to the keys (Escape would deselect the open message), so it needs `stopPropagation` there and `defaultPrevented` checked in App; (b) a refused outbox message cannot be edited or opened in Compose again, only read and discarded; (c) a scheduled send that fails is marked `failed` server-side (`server/routes/send.js`) and is never retried or shown (`MailAPI.scheduled` and `cancelScheduled` have no UI caller): silent loss of a scheduled message, needs a design choice (retry, then surface it); (d) the earlier lists: `cacheFolderList` reads every cached value to find stale keys, a body request in flight when its account is removed can still write one stray entry, an attachment of a cached message cannot be downloaded offline, `parseAddr` with a string `from`.

## Review run 2026-11-20 (no open item; review mode, unattended)

`ROADMAP.md` had no open `[ ]` item. Two independent judges (opus, sonnet) were shown five candidates (the "Still open" lists plus new findings) and both ranked the scheduled-mail failure first; both also found, independently, the persistence bug below. Their one disagreement (strip a sent mail's body and attachments in the same change, opus, or leave that out, sonnet, because `tests/e2e-real/sending.spec.ts` reads `subject` and `status` after delivery) is decided in the design doc: left out.

- [x] **A scheduled mail was lost, silently, by one transient error; a failed `scheduled.json` write marked a delivered mail failed and could end the process** — done 2026-11-20. Design: `docs/design/review-2026-11-20-scheduled-retry.md`; plan: `docs/plans/review-2026-11-20-scheduled-retry.md`.
  - Problem 1: `processScheduledMessages` (`server/routes/send.js`) set `status = 'failed'` on any send error and only `pending` mail is ever dispatched, so a DNS blip, a refused connection, a timeout or a 4xx reply lost the mail for good; `MailAPI.scheduled` and `cancelScheduled` have no UI caller, so nobody saw it. Problem 2: `.then(markSent + saveScheduled).catch(markFailed + saveScheduled)`: when the save threw after a successful send, the catch marked the delivered mail `failed`, its own save threw again, and the unhandled rejection ends a Node 22 process (no `unhandledRejection` handler exists); on disk the mail stayed `pending`, so a restart sent it again. Reproduced with a probe that made `scheduled.json` a directory.
  - `server/lib/sendRetry.js` (new, pure): `classifySendError` (an allowlist: reply 4xx and connectivity codes are transient, everything else, including a certificate or TLS setup problem and `ETLS`, is permanent), `isAmbiguousFailure` (a timeout, drop or reset with no reply: the server may have received the mail; at most 3 attempts), `retryDelayMs` (1, 5, 15 minutes, then 60), `describeSendError` (one line, 300 characters), `newMessageId` (punycode sender domain, else `localhost`), `afterFailedAttempt` (the fields to record; gives up when the next try would pass 24 hours after the later of the scheduled time and the first attempt, or at 30 attempts).
  - `server/routes/send.js`: `processScheduledMessages(send, clock)` with an injectable clock; due means `pending` and `nextAttemptAt` (else `scheduled`) has come; the Message-ID is created before the first attempt and saved, `sendScheduledMessage` passes it to nodemailer; outcome and persistence are separate (`persistScheduled` never throws, the status is set in memory first, a final `.catch` is a safety net). `scheduled.json` entries gain `messageId`, `attempts`, `firstAttemptAt`, `nextAttemptAt`, `lastError`; old entries have none and load as zero attempts.
  - Tests (32 new; the 4 existing scheduler tests are unchanged and pass): `server/lib/sendRetry.test.js` (18, including real nodemailer errors for a closed port and for a server that hangs up) and 14 added to `server/scheduler.test.js` (retry timing, delay counted from the failure, permanent failure, 24 hour limit and removal of the retry time, an overdue mail at start-up, the ambiguous cap, saved fields and a restart, legacy entries, a stable Message-ID saved before the attempt, a kept Message-ID, a failing `scheduled.json` write after a success and after a failure with `unhandledRejection` watched, a deletion during a send and during the wait). Against the old `send.js` 12 of the 14 added scheduler tests fail (the other two, a legacy entry and a kept Message-ID, guard behaviour that must not change). Mutation checks, each killed by at least one test: unknown errors transient, no 24 hour limit, the window counted from the scheduled time only, the delay counted from the tick, a Message-ID per attempt or not saved before the attempt, `nextAttemptAt` ignored, the old retry time kept after give-up, no ambiguous cap, a certificate error or `ETLS` transient, no punycode, a 4xx or a refused connection counted as ambiguous, the old `.then().catch()` chain with unguarded saves. One mutant survives by construction: an unguarded `saveScheduled()` alone, because the final `.catch` safety net (defence in depth) absorbs it; unguarded saves without the net fail 3 tests.
  - Review: one independent opus read of the diff: no Critical or High. Medium, applied: a mail whose `250` never arrives could have been delivered about 26 times in a day (now at most 3 attempts after an ambiguous failure, with the reason in `lastError`); a certificate or wrong-host error would have shown as `pending` for 24 hours (now permanent, `ETLS` too). Low, applied: the 24 hour window now starts at the first attempt for a mail that was already overdue (a server that was off over a weekend), the Message-ID domain is punycoded. Low, not applied: `EAUTH` with a 454 reply is retried hourly (the reply code wins, a provider saying "later" is right); the old test "not retried automatically" keeps its name though it now means "a permanent error is not retried"; a `DELETE /api/scheduled/:id` still cannot stop a send already in flight (pre-existing).
  - Decisions: allowlist, so an unknown error is not retried; stable Message-ID rather than treating all connection errors as permanent; the retry count after an ambiguous failure is a judgement (3), not a measured value; no UI.
- Accept (verified 2026-11-20, Node 22.23.5): baseline on main f68d7ca: `npx vitest run` 458 pass (56 files), `node --test` over every server test file except `starttls.test.js` 425 pass (that file hangs in this sandbox, unrelated), `npm run typecheck` 0 errors, `npm run build` clean (there is no `lint` script); after: `npx vitest run` 458 pass (56 files, no client file changed), the same server set 457 pass / 0 fail (+32), `npm run typecheck` 0 errors, `npm run build` clean, `npm run check:redos` ok.
- Not run: `npm run test:e2e:real` (needs podman or docker; none in the sandbox) and `tests/desktop/run-desktop-smoke.sh` (needs WebKitGTK), so AGENTS.md gates 1 and 3 are not met for this change; no real SMTP server was available, the retry is tested with injected senders and with nodemailer's real errors for a closed port and a hang-up. Open: a real-stack journey that schedules a mail while the SMTP server is stopped, starts it, and asserts the mail arrives once and `scheduled.json` says `sent`.
- Still open (found in this review, not taken, in the order the judges ranked them): (a) **state files are not crash-safe**: `server/lib/state.js` writes `accounts.json`, `scheduled.json`, `rules.json` with a plain `writeFileSync` and reads them at import with a bare `JSON.parse` (only `ruleCursors` is guarded), so a crash or a full disk during a write leaves a truncated file and the server will not start until it is deleted by hand; write to a temp file and rename (`server/lib/pgp.js` already does), and move an unreadable file aside (`<name>.corrupt-<time>`) instead of crashing; (b) **`scheduled.json` grows without bound**: `sent` and `failed` entries are never removed and keep their `text`, `html` and base64 attachments, every status change rewrites the whole file synchronously, and `GET /api/scheduled` returns all of it; strip the heavy fields when a mail is sent (keep `subject` and `status`, `tests/e2e-real/sending.spec.ts` reads them) and prune old stubs; (c) **nothing in the UI lists scheduled or failed mail** (`MailAPI.scheduled` and `cancelScheduled` have no caller), so a `failed` mail is still invisible; `lastError`, `attempts` and `nextAttemptAt` are stored for it; (d) `ContextMenu.svelte` has no `role="menu"`, no focus management and no arrow-key navigation; (e) a refused outbox message cannot be edited or re-opened in Compose; (f) a message without `accountId` falls back to the active account, `id = Date.now()` can collide, `GET /api/scheduled` is not scoped to an account, and nothing is dispatched until the first 30 second tick after start; (g) a partly rejected recipient list resolves as success in nodemailer (`info.rejected`) and is neither retried nor reported.

## Review run 2026-11-21 (no open item; review mode, unattended)

`ROADMAP.md` had no open `[ ]` item. The first entry of the 2026-11-20 run's "Still open" list, which two judges (opus, sonnet) had ranked first among the candidates there, was re-checked in the code (still true, reproduced) and taken without a new ranking.

- [x] **A damaged state file stopped the server from starting for good, and every save could damage one** — done 2026-11-21. Design: `docs/design/review-2026-11-21-state-files.md`; plan: `docs/plans/review-2026-11-21-state-files.md`. This is item (a) of the 2026-11-20 run's "Still open" list.
  - Problem: `server/lib/state.js` read `accounts.json`, `account.json`, `scheduled.json` and `rules.json` at import with a bare `JSON.parse` (only `rule-cursors.json` was guarded), so one empty, truncated or non-JSON file ended the process before it listened, at every start, until the file was deleted by hand; valid JSON of the wrong type (`null`, `{}`) loaded and then threw on the first request or scheduler tick. Every saver used `fs.writeFileSync`, which truncates first, so a kill or a full disk during a save produced exactly that file.
  - `server/lib/jsonFile.js` (new): `writeFileAtomic` (temp file `<name>.<pid>.tmp` created exclusively with the exact mode after removing a leftover, fsync, rename, directory fsync; follows a symlink including one that points nowhere; temp file removed on every failure; falls back to writing in place on `EBUSY`/`EXDEV`/`EACCES`/`EPERM`/`EROFS`, the old behaviour, so a bind-mounted file or a read-only directory around a writable file keeps working; an `fsync` the file system rejects with `EINVAL`/`ENOTSUP`/`ENOSYS` is tolerated; a write that makes no progress throws), `readJsonFile` (no file: fallback; not JSON or wrong shape: renamed to `<name>.corrupt-<UTC time>`, with a counter if the second is taken, fallback returned, one log line without the file's text; any other read error such as `EISDIR` is thrown; a UTF-8 byte order mark is read through), `removeStaleTempFiles`, `resolveLink`.
  - `server/lib/state.js`: accounts, legacy account, scheduled mail and rules load through `readJsonFile` (accounts and scheduled mail must be a list of objects, rules any list: the engine skips what is not a rule), `rule-cursors.json` must be an object, a damaged `accounts.json` is not replaced by an old `account.json`, stale temp files of dead processes are removed at start; the five savers (`saveAccounts`, `saveScheduled`, `saveRules`, `saveRuleCursors`, `setRememberedAccount`) use `writeFileAtomic`. `.gitignore`, `.dockerignore` and the README cover `server/*.corrupt-*` and `server/*.tmp`.
  - Tests (63 new, all in `node --test`): `server/lib/jsonFile.test.js` (36) and `server/stateFiles.test.js` (27, boots `state.js` in a child process). Against the old `state.js` 15 of the 23 first-round `stateFiles` tests fail and the others guard behaviour that must not change (healthy files, legacy migration, a directory where a file should be). Mutation checks, each killed by at least one test: direct write instead of temp and rename, temp file left behind, a link not followed or moved instead of its target, the file's text in the log, the shape ignored, every read error swallowed, delete instead of set aside, a same-second name reused, a short write not looped, no BOM handling, no in-place fallback, the fallback on every error, a stale temp file reused, strict `fsync`, no data `fsync`, no progress guard (hangs, ended by the test timeout), a live process's temp file removed, any temp file removed, a legacy account resurrected, strict rules, any type of cursors, no sweep at start, each saver and the rules load put back to the old call. One mutant (the directory `fsync`) is untested by construction: it is best effort and its failure is swallowed; a test counts that two `fsync` calls happen.
  - Review: two independent reads of the diff (opus, sonnet), no Critical. Applied: High, quarantined and temp files hold plaintext passwords and were not git- or docker-ignored (a legacy checkout keeps its state in `server/`, where `git add -A` would stage them); Medium, a `rules.json` with one stray entry would have set every rule aside although the engine tolerates it, a bind-mounted single file or a read-only directory around a writable file made saves fail where they worked before; Low, a leftover temp file lent its mode and, as a symlink, its target, temp files of a killed process piled up, a dangling link was replaced instead of followed, a damaged file behind a link moved the link, a damaged `accounts.json` could bring an old `account.json` back, a `rule-cursors.json` of the wrong type crashed every list, a write that returns 0 would loop. Not applied (recorded below): a banner for the user, the read-then-rename race between two processes, retrying a rename that Windows refuses because a scanner holds the file (the in-place fallback covers `EPERM`/`EBUSY`), the data directory of a legacy checkout switching to the per-user one after its only marker file was set aside (the log line prints the path).
  - Decisions: quarantine rather than refuse to start; no `.bak` copy (a second copy of a file with passwords; atomic writes remove the way this program damages a file); no repair of a truncated file; the in-place fallback keeps the old behaviour where the new one cannot run, instead of failing the save; `rule-cursors.json` is dropped rather than set aside (tiny, re-derived).
- Accept (verified 2026-11-21, Node 22.23.5): baseline on main dce6928: `npx vitest run` 458 pass (56 files), `node --test` over every server test file except `starttls.test.js` 457 pass, `npm run typecheck` 0 errors (3 warnings), `npm run build` clean; after: `npx vitest run` 458 pass (56 files, no client file changed), the same server set 520 pass / 0 fail (+63), `npm run typecheck` 0 errors (3 warnings), `npm run build` clean, `npm run check:redos` ok.
- Not run: `npm run test:e2e:real` (needs podman or docker; none in the sandbox) and `tests/desktop/run-desktop-smoke.sh` (needs WebKitGTK), so AGENTS.md gates 1 and 3 are not met for this change. Open: a real-stack journey that starts the server on a data directory holding a truncated `accounts.json`, asserts it comes up showing the setup screen and that `accounts.json.corrupt-*` exists. The `state.js` boot paths are exercised for real in child processes against a real temp directory, not against a mocked file system, except for the failure injections (a stubbed `renameSync`, `writeSync`, `fsync`).
- Still open (found in this review, not taken): (a) nothing tells the user that a file was set aside: the desktop shell does not show the backend's log, so after a damaged `accounts.json` the user sees the setup screen with no explanation (keep the list in memory, return it from a health or account route, show a banner); (b) `lib/pgp.js` still writes `pgp_publics.asc` with a plain `writeFileSync` and its private-key writes have no `fsync`; (c) `scheduled.json` grows without bound (item (b) of the 2026-11-20 list) and each status change rewrites all of it synchronously, now with an `fsync`; (d) the earlier list: `ContextMenu.svelte` keyboard support, a refused outbox message cannot be edited, nothing in the UI lists scheduled or failed mail, `id = Date.now()` collisions, a partly rejected recipient list.

- [x] **2026-11-21 "still open" items 1–8** — 2026-12-02 (branch `fix/review-open-items`, design `docs/design/review-2026-12-02-open-items.md`).
  - (a) Damaged state file: listed in `GET /api/status` `damagedFiles`, shown by `DamagedFilesNotice.svelte` (also on the setup screen), Dismiss remembered. The real-stack journey the 2026-11-21 entry asked for is `tests/e2e-real/damaged-state.spec.ts`.
  - (b) `pgp_publics.asc` and the private keys are written with `writeFileAtomic`; a key temp file left by a killed save is removed at start.
  - (c) `scheduled.json`: a sent mail keeps no body/attachments/Bcc; sent entries older than 30 days are pruned.
  - (d) Scheduled panel (sidebar → Scheduled): pending (Edit takes the mail back and opens it in Compose, Cancel), failed (error, Edit, Discard), sent (refused recipients). `GET /api/scheduled` is scoped to the account and returns summaries; `GET /api/scheduled/:id` for editing.
  - (e) Outbox → Edit and Scheduled → Edit reopen the message in Compose; the original goes only once the new version is sent/queued/saved; an outbox message being edited is held so coming back online does not send the old version; it is sent from its own account.
  - (f) Right-click menu: `role="menu"`, focus, arrows/Home/End, Escape/Tab, keys do not reach the app behind it.
  - (g) Scheduled ids are random UUIDs. (h) Recipients the server refused are reported (`rejected`, toast, scheduled entry); the stack's SMTP sink refuses `refused-…@` for the tests.
  - Open: a draft saved from an outbox message of another account lands in the active account's Drafts.
  - Tests: `server/scheduledApi.test.js`, `server/pgpKeyFiles.test.js`, `server/stateFiles.test.js`, `server/lib/jsonFile.test.js`, `src/__tests__/editUnsent.test.ts`, `editScheduledWaiting.test.ts`, `tests/e2e-real/scheduled-edit.spec.ts`, `damagedFilesNotice.test.ts`, `contextMenuKeyboard.test.ts`, `offlineOutbox.test.ts`, `tests/e2e-real/unsent.spec.ts`, `tests/e2e-real/damaged-state.spec.ts`.

- [x] **Several PGP keys per account + GnuPG's keys (asked once)** — 2026-12-03 (design `docs/design/pgp-multikey-gnupg.md`).
  - Every key of a paste is kept (also a two-key GnuPG export, which used to be cut to its first key without a word); decryption picks the key the mail names; each locked key opens with its own passphrase; the first key signs ("Make default"); one key can be removed. Mail for a key set up nowhere names its key ID.
  - GnuPG: asked once (setup screen, Settings → PGP, or the first mail that needs it), then automatic; gpg decrypts with its own passphrase dialog, the key never leaves GnuPG; "decrypted below by GnuPG"; a checkbox in Settings changes it.
  - Tests: `server/pgpmultikey.test.js`, `server/gnupg.test.js`, `src/__tests__/pgpKeysUi.test.ts`, `encryptedAttachment*.test.ts`, `tests/e2e-real/pgp-keys.spec.ts`.

## Later (P2)

- [ ] **Android app (APK)** (user-requested, 2026-12-25). Leoposta as an
  installable APK, built for Android and GrapheneOS, not the PWA in a wrapper.
  - Scope: the features Leoposta has today (`docs/features.md`), not a larger set.
    (Read from the request as "navigation like FairEmail, features as Leoposta
    has now"; confirm with the owner before the design is written.)
  - Navigation: as easy as FairEmail's on a phone. One hand, a folder drawer,
    list to message to back, swipe to the next message, swipe actions on rows,
    actions at the thumb. The look stays Leoposta's own; no copied design.
  - GrapheneOS: works without Google Play services (no Firebase Cloud Messaging;
    new mail through a connection the app keeps itself), no proprietary
    dependency, no tracker, only the permissions it needs, a signed APK that can
    be installed and updated without a store, screen lock with the system's
    biometric or PIN prompt.
  - Open decisions for `docs/design/android.md` (brainstorm first, AGENTS.md
    workflow): where the IMAP/SMTP/DAV code runs on the phone (the backend is
    Node today), how much of the Svelte UI is shared, where mail and keys are
    stored, how battery and data use are kept low, the lowest Android version.
  - Not started. No code, no design document yet.

- **Taken over from FairEmail** (user-requested, 2026-12-25; chosen from a
  comparison of its feature list with `docs/features.md` and the code). Each is
  open; specify it (AGENTS.md workflow) before building it.
  - [ ] **Unified inbox** over all accounts. Today one account is shown at a time.
  - [ ] **Conversation view**: the messages of a thread shown together. The
    "Group messages by thread" option was removed because nothing was behind it.
  - [ ] **Notification for new mail.**
  - [ ] **Formatting bar in the editor** (bold, italic, lists, links, size,
    colour). Formatting arrives today only by paste, Markdown or a quoted original.
  - [ ] **S/MIME sign and encrypt.** OpenPGP is there; an S/MIME mail is only
    recognised.
  - [ ] **Snooze**: hide a message until a chosen time.
  - [ ] **Export of the settings** (and import, so the export can be used).

- **Taken over from plMail** (user-requested, 2026-12-25; chosen from a numbered
  comparison of plMail v0.6.0 with `docs/features.md` and the code). Each is open;
  specify it (AGENTS.md workflow) before building it. plMail is AGPL-3.0 and
  Leoposta is MIT: take the idea, never its code, texts or images.
  - Security
    - [ ] **Encrypt the stored passwords.** `accounts.json` holds the IMAP, SMTP
      and DAV passwords in plain text (file mode 0600). Decide in the spec where
      the key lives (system keyring on the desktop, a separate file or environment
      variable in the container), how existing files are migrated and what happens
      to `.corrupt-*` copies.
    - [ ] **Find recipients' OpenPGP keys online**: Web Key Directory (a lookup at
      the recipient's own domain) and key servers. Today `POST /api/pgp/lookup`
      searches only the local keyring. The lookup tells that server whom you write
      to, so it needs a switch.
    - [ ] **Create an OpenPGP key in the app.** Today a key can only be imported.
    - [ ] **Publish your OpenPGP key and recover it**: upload to keys.openpgp.org,
      Web Key Directory for your own domain, and a recovery phrase for the private
      key. After "Create an OpenPGP key in the app".
  - Accounts
    - [ ] **Several sender addresses per account** (aliases), each with its own
      sender name, and catch-all domains: a reply goes out from the address the
      mail was sent to.
    - [ ] **Server settings filled in by provider** when an account is added.
    - [ ] **Account health page**: what is broken (sign-in refused, mail or calendar
      sync stopped, changes not sent), what it means and a button that repairs it.
      Builds on Preferences > Offline.
    - [ ] **Colour per account**, shown in the message list. With "Unified inbox".
  - Calendar and tasks
    - [ ] **Event reminders**: set in the event editor, stored in the event (VALARM),
      shown as a notification. Shares its delivery with "Notification for new mail".
    - [ ] **Change or delete one occurrence** of a repeating event. Today every
      change and delete applies to the whole series.
    - [ ] **Day view, agenda view and an hourly grid** for day and week.
    - [ ] **Drag and resize events** with the mouse. After the hourly grid.
    - [ ] **Join button for online meetings** (Teams, Zoom, Google Meet, Webex,
      Jitsi, Nextcloud Talk) in the event and on the invitation card.
    - [ ] **Subscribe to a public calendar** by its address (`.ics`, `webcal:`),
      read-only. The server fetches a user-supplied address: refuse private and
      loopback targets.
    - [ ] **Export of calendars (`.ics`) and contacts (`.vcf`).** Import exists.
    - [ ] **Tasks** with two-way CalDAV sync (VTODO): lists, due date, steps,
      repeats, reminders.
    - [ ] **Events found in mail**: bookings with machine-readable markup, and dates
      in the text. Offer them for adding, never add them unasked; ignore Junk and
      senders that fail authentication.
  - Contacts
    - [ ] **More contact fields**: several e-mail addresses and phone numbers,
      birthday, photo. Today the editor shows one address and one number.
    - [ ] **Add a sender or recipient to the contacts** from an open message.
    - [ ] **Find and merge duplicate contacts**, with a preview before the merge.
    - [ ] **All mail with a contact**, listed on the contact, across folders.
  - App
    - [ ] **Choose which mail notifies**, per account and folder. With
      "Notification for new mail".
    - [ ] **Home-screen widget with the message list.** Part of "Android app (APK)".
  - Chosen as well and already listed above: unified inbox, S/MIME, notification for
    new mail, export of the settings, Android app.

- [ ] **Further candidates from the FairEmail comparison** (not agreed; pick and
  specify one before building it).
  - Reply templates.
  - POP3 accounts.
  - Sign-in with OAuth for providers that require it.
  - Colours for folders, avatars, coloured stars.
  - Notification actions (archive, delete, reply).
  - Sync schedule (times at which mail is not fetched).
  - Automatic classification of mail into folders learned from what you move.
  - App lock with PIN or biometrics (belongs to the Android app above).
  - Read receipt request and message priority.

- [ ] **Consume the Leoforma shell contract instead of `src/lib/shell.ts`**
  (Leoforma issue #15; unblocked by Leoforma v0.3.0, mostly done in PR #111,
  2026-12-12).
  - Done: Leoposta is pinned to the v0.3.0 tarball. `src/lib/shell.ts` parses
    the shared payload with `sanitizeShellAppearance` and writes it with
    `applyShellAppearance`. The Leoposta-only fields (`platform`, `desktop`,
    `accentRgb`, `titlebarActions`, `overlayScrolling`, `windowControls`) stay
    a local extension type parsed beside the contract, and a payload without
    `platform` is still rejected locally. `<html>` carries `data-theme` instead
    of `data-color-scheme`, and the fonts are `--ds-font-sans`, `--ds-font-mono`
    and `--ds-shell-font-size` (`gnome.css`, `public/boot.js`, tests,
    `docs/design/native-ui.md`). The package root is imported; the build grew
    by 1.1 kB and contains no Preact code, so no `./shell` subpath is needed.
    `src/__tests__/shellContract.test.ts` pins the differences to the previous
    sanitiser: the 100 character family limit is now checked after trimming,
    the contract accepts a payload without `platform`, and it drops the
    Leoposta-only fields. The Rust side is unchanged: the host globals stay
    `__LEOPOSTA_SHELL__` and `__leopostaShellUpdate`.
  - Evaluated, not adopted: (a) `watchShellAppearance` (2026-12-13). It reads
    the payload from `__LEOFORMA_SHELL__` and `__leoformaShellUpdate` (both keys
    can be set through its options, so the host globals could stay), but it
    hands `onChange` only the contract fields, drops the rest, and applies a
    payload even when `platform` is missing, which `sanitizeShell` rejects
    today. The Leoposta-only fields could only be parsed by wrapping the update
    hook it installs, so the payload would be read twice and every update would
    call `applyShellAppearance` before Leoposta's own `apply()`, which merges
    `prefers-reduced-motion` into `data-reduced-motion` and sets `data-platform`,
    `data-shell` and the browser media-query fallbacks; the two would write the
    same attributes in turn. No regression-free gain, so `startPlatform` keeps
    its own hook and listeners.
    (b) Done: `--font-size-base` in `gnome.css` is the shell font size times
    `--ds-shell-text-scale` (1 when the shell sends none), so the base font of
    the GNOME skin follows a text scale other than 1, live. Text sized in px
    elsewhere in the components does not scale with it. Tests:
    `src/__tests__/shellTextScale.test.ts`,
    `tests/e2e-real/shell-text-scale.spec.ts`.
    (c) The GNOME accent
    table in `gnome.css` stays until Leoforma's `data-palette="adwaita"`
    accents (leoforma#22) cover it; that is a visual change and needs new
    screenshots. (d) `data-window-buttons-start` and `-end` are written but
    unused. (e) `src/styles/macos.css` moved to `data-theme`; it sets fixed
    system fonts and reads no shell font property, so it needed no `--ds-*`
    change. (f) The Docker-based `npm run screenshots` was
    not run. (g) Delete dead code and update `ARCHITECTURE.md`.
- [x] Public GitHub repo + `MIT LICENSE` + leotheca-style README —
  `LICENSE` (MIT) added in review C2; README rewritten in review C3.
- [x] E2E tests (Playwright) — `AGENTS.md:142`.
- [x] Mobile / touch refinements — `AGENTS.md:27`. Touch-target a11y
  pass (verified 2026-11-07): every icon-only button now carries an
  `aria-label`; hit areas raised to ≥44×44px (`.action-btn`, `.msg-btn`,
  `.star-btn`, `.back-btn`, `.icon-btn`, Compose `.close-btn`); MessageList
  action bar (Reply/Forward/Archive/Delete) now reachable on mobile
  (`max-width:768px`) instead of `display:none`; row height raised 64→76px
  and `ROW_HEIGHT` constant kept in sync. 66/66 unit tests + `vite build`
  green. Swipe-to-act gestures (AGENTS.md "Swipe to archive/delete,
  long-press for context menu") deferred as an optional enhancement —
  actions are already reachable via the on-screen action bar.
- [x] i18n — decision 2026-11-07: English-only for now (user); no further
  language work scheduled.
- [x] Calendar + Contacts: already wired to CalDAV/CardDAV via
  `davRequest` (`server/index.js:741`) against `DAV_HOST` env —
  multi-account scoping (commit `4e2f84d`) + import validation
  (`server/lib/vcf.js` + `server/contactImport.test.js`, 16 tests).
- [x] i18n (start en, add de/es/fr) — English-only shipped; user
  confirmed English-only is fine for now. Reopen if any language is
  actually requested.

## Security audits (recurring)

- [~] **First security audit** — run-1 done 2026-11-06 (guidance mode,
  `~/.config/opencode/skills/security-audit/`). Result: 5 `needs_validation`
  + 1 `rejected`, 0 `confirmed` (no OS sandbox on this machine → skill keeps
  runtime-proven items at `needs_validation`). Artifacts:
  `~/security-audit-skill/leoposta/run-1/` (`findings.json` PASS, `REPORT.md`).
   Source fixes applied 2026-11-06:
   - [x] `server/index.js:43` write `account.json` with `{ mode: 0o600 }`
   - [x] `server/index.js:16` collapse wildcard `cors()` to an origin allowlist
   - [x] `src/lib/sanitizeHtml.ts` URI-scheme forbid + `rel=noopener` hook (registered via `addHook`; real since review B3)
   - [x] outbound `bodyHtml` sanitize / force text/plain (server: `scrubOutboundHtml`)
- Guidance-mode pass on `sanitizeHtml.ts` + `MessageView.svelte` (2026-11-07, review B3/B4): fixed a tracking bypass (CSS escape `\75rl(` / `image-set()` in `style`) by dropping such styles. `needs_validation`: other browser-specific CSS fetch vectors inside kept `style` values (render-test in the Tauri webview; CSP `img-src https:` does not stop them).
- Re-run in full-audit mode after each P0 lands (multi-account, signature)
  and after provisioning an OS sandbox to flip `needs_validation` → confirmed.

## Review feedback (2026-11-07, written so a small model can execute each item)

How to work these: take ONE item, do its prerequisite first, write the failing test, make it pass, run the item's **Accept** command and paste its output into the commit body. Never tick `[x]` before the Accept command passes. Before adding any npm package run `npm view <name> version license` and pin the exact version. Line numbers are for commit 8244ff3; re-find them with `grep -n` if they moved.

### Review A. Make the server testable (do this first)

- [x] **A1. Export `createApp()` and add a server test harness**
  - Problem: `server/index.js` (1425 lines, 33 routes) builds the Express app and calls `app.listen` at the bottom (line ~1421), so nothing can be tested. There are 16 tests in total (`src/__tests__`), none for the server.
  - Steps: (1) in `server/index.js` wrap everything from `const app = express()` to the last route in `export function createApp() { ... return app }`. (2) Keep module-level state (`account`, `scheduledMessages`, `pool`) inside the closure or in a `state` object passed in. (3) At the bottom: `if (import.meta.url === pathToFileURL(process.argv[1]).href) { createApp().listen(PORT, HOST, ...) }`. (4) Create `server/server.test.js` using `node:test` and `fetch`: start `createApp().listen(0, '127.0.0.1')`, call `GET /api/account`, assert status 200 or 404 (read the route first), close the server. (5) Add script `"test:server": "node --test server"` to `package.json`.
  - Accept: `npm run test:server` exits 0 and prints at least 1 passing test; `npm run server` still starts on `127.0.0.1:3001`.

### Review B. Security (highest risk first)

- [x] **B1. Local API has no authentication**
  - Problem: all 33 routes in `server/index.js` (`grep -nE "app\.(get|post|put|delete)" server/index.js`) answer any local process or any page that passes the CORS check at line 30. Nothing checks a credential, and the routes read mail, send mail and sign with the PGP key.
  - Steps: (1) after A1, add `server/lib/auth.js` exporting `requireToken(token)` that reads header `x-leoposta-token`, compares with `crypto.timingSafeEqual` (compare equal-length Buffers; return 401 JSON `{error:'unauthorized'}` otherwise). (2) In `createApp()` generate `const token = process.env.LEOPOSTA_TOKEN || crypto.randomBytes(32).toString('hex')`; mount `app.use('/api', requireToken(token))` right after the `cors(...)` line, except `GET /api/health` (add it, returns `{ok:true}`). (3) Print the token once at start when it was generated. (4) `src/api/index.ts`: add the header to every request from `import.meta.env.VITE_LEOPOSTA_TOKEN`. (5) Document `LEOPOSTA_TOKEN` and `VITE_LEOPOSTA_TOKEN` in `README.md`.
  - Accept: tests in `server/server.test.js`: no header gives 401, wrong header gives 401, right header gives 200, `/api/health` gives 200 without a header. `npm run test:server` passes.

- [x] **B2. Tauri content security policy is disabled while untrusted mail HTML is rendered**
  - Problem: `src-tauri/tauri.conf.json:26` has `"csp": null`, and `src/components/MessageView.svelte:190` injects mail HTML with `{@html sanitizeHtml(msg.bodyHtml)}`. One sanitizer bypass is then script execution inside the desktop app.
  - Steps: (1) set `"csp"` to `"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: cid: https:; font-src 'self' data:; connect-src 'self' http://127.0.0.1:3001; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"`. (2) Add `src/__tests__/tauriConf.test.ts` that reads `src-tauri/tauri.conf.json` with `fs.readFileSync`, parses it, and asserts `app.security.csp` (check the real key path in the file) is a string containing `default-src 'self'`, `object-src 'none'` and `frame-src 'none'`, and does not contain `script-src 'unsafe-inline'`.
  - Accept: `npm test` passes the new test; `grep -n '"csp": null' src-tauri/tauri.conf.json` prints nothing.

- [x] **B3. The `rel="noopener noreferrer"` hook never runs, and the sanitizer allows risky attributes**
  - Problem: in `src/components/MessageView.svelte` the function `afterSanitizeAttributes` (line 27) is placed inside the DOMPurify config object. DOMPurify ignores it there; hooks only work through `DOMPurify.addHook`. The security-audit entry above marks this `[x]`, which is not true. `ALLOWED_ATTR` (lines 18-21) also allows `id` and `name` (DOM clobbering), `style` (can load remote `url(...)`), and form leftovers (`checked`, `disabled`, `selected`, `value`, `type`, `accept`).
  - Steps: (1) create `src/lib/sanitizeHtml.ts` with `export function sanitizeHtml(html: string): string` containing the current tag list and a trimmed attribute list: remove `id`, `name`, `checked`, `disabled`, `selected`, `value`, `type`, `accept`, `longdesc`, `mailto`. (2) Register hooks once at module load: `DOMPurify.addHook('afterSanitizeAttributes', (node) => { ... })` that (a) sets `rel="noopener noreferrer"` on every `A` with a `target`, and (b) deletes the `style` attribute when its value matches `/url\s*\(|expression\s*\(|@import/i`. (3) Delete the inline function from `MessageView.svelte` and import this one. (4) Add `src/__tests__/sanitizeHtml.test.ts` (first line `// @vitest-environment jsdom`; if the `jsdom` package is missing, add it as a devDependency pinned exactly).
  - Tests that must exist and pass: `<a href="https://x" target="_blank">` gets `rel="noopener noreferrer"`; `<a href="javascript:alert(1)">x</a>` has no `href`; `<img src="x" onerror="alert(1)">` has no `onerror`; `<div id="a" name="b">` has neither attribute; `<p style="background:url(http://t/p.gif)">` has no `style`; `<p style="color:red">` keeps `style`.
  - Accept: `npx vitest run src/__tests__/sanitizeHtml.test.ts` passes.

- [x] **B4. Remote images load automatically (tracking pixels)**
  - Problem: `src` with `https:` is allowed by `ALLOWED_URI_REGEXP` (MessageView.svelte line ~25), so opening a mail tells the sender when and from which IP it was read.
  - Steps: (1) in `sanitizeHtml.ts` add an `afterSanitizeAttributes` branch: for `IMG` with `src` matching `/^https?:/i`, move the value to `data-remote-src` and remove `src`. (2) Export `hasRemoteImages(html: string): boolean`. (3) In `MessageView.svelte` show a one-line banner "Remote images blocked" with a button "Load images" when `hasRemoteImages(msg.bodyHtml)`; the button re-renders with an option `{ allowRemoteImages: true }` that skips step (1). (4) Per-message only; do not persist anything.
  - Accept: tests: default sanitize turns `<img src="https://t/p.gif">` into an element with `data-remote-src` and no `src`; with `allowRemoteImages: true` the `src` stays. `npx vitest run` passes.

- [x] **B5. PGP passphrase is stored in plain text next to the private key**
  - Problem: `server/index.js:1113` defines `PGP_PASS_FILE` (`pgp_passphrase.txt`), line 1138 writes the passphrase to it, line 1163 reads it back to unlock the private key. Anyone who can read the folder has key and passphrase, which makes the passphrase pointless.
  - Steps: (1) remove the write at line 1138 and the read at line 1163. (2) Keep the unlocked key only in memory in a variable `unlocked = { key, expiresAt }` with a 15 minute idle timeout (`const KEY_TTL_MS = 15 * 60 * 1000`), refreshed on each use. (3) Add route `POST /api/pgp/unlock` taking `{ passphrase }` and returning `{ ok: true }` or 401; sign/decrypt routes return 409 `{ error: 'pgp_locked' }` while locked. (4) On startup, if `pgp_passphrase.txt` exists, log a warning "pgp_passphrase.txt is no longer used; delete it" and do NOT read or delete it. (5) Make the `hasPassphrase` field (line ~1120) mean "private key is passphrase protected".
  - Accept: server tests: signing while locked gives 409; after `/api/pgp/unlock` with the right passphrase signing works; a wrong passphrase gives 401; no code path reads `pgp_passphrase.txt` (`grep -n pgp_passphrase server/index.js` shows only the warning).

- [x] **B6. IMAP and SMTP passwords are stored in plain text in `account.json`**
  - Problem: `server/index.js:45-58` loads and saves `account.json` (mode 0600) including `imapPass` (line 141) and `smtpPass` (line 253).
  - Steps (small slice first): (1) in the account load function, if env `LEOPOSTA_IMAP_PASS` / `LEOPOSTA_SMTP_PASS` is set use it instead of the file value. (2) When saving, omit `imapPass` and `smtpPass` for any password that came from the environment. (3) Document in `README.md` a "Credentials" section stating exactly what is stored where (account.json, scheduled.json, pgp_private.asc) and the env-var option. (4) Follow-up item, do not start it in the same change: store passwords in the OS keychain through a Tauri command.
  - Accept: server test: with `LEOPOSTA_IMAP_PASS=secret` set, after `POST /api/account` the file `server/account.json` does not contain the string `secret`.

- [x] **B7. Outbound HTML scrub is a list of regexes and is easy to bypass**
  - Problem: `scrubOutboundHtml` (`server/index.js:16-27`) strips `<script>` and `on*=` with regexes. Nested or malformed markup passes, for example `<scr<script>ipt>alert(1)</scr</script>ipt>` and `<img src=x onerror=alert(1)>` variants.
  - Steps: (1) run `npm view sanitize-html version license`, add it pinned exactly. (2) Replace the function body with `sanitizeHtml(html, { allowedTags: [<same list as src/lib/sanitizeHtml.ts>], allowedAttributes: { a: ['href','target','rel'], img: ['src','alt','width','height'], '*': ['style'] }, allowedSchemes: ['https','http','mailto','tel','cid'], transformTags: { a: sanitizeHtml.simpleTransform('a', { rel: 'noopener noreferrer' }) } })`. (3) Add `server/scrub.test.js`.
  - Tests that must pass: the two strings above produce output with no `<script`, no `onerror`; `<a href="  javascript:alert(1)">x</a>` loses its `href`; `<svg onload=alert(1)>` is removed; plain `<p>hi</p>` is unchanged.
  - Accept: `node --test server/scrub.test.js` exits 0.

- [x] **B8. Request bodies up to 50 MB for every route**
  - Problem: `server/index.js:31` `express.json({ limit: '50mb' })` lets any caller make the server buffer 50 MB on routes that need a few hundred bytes.
  - Steps: (1) default `express.json({ limit: '1mb' })`. (2) Mount a second parser only on the send route: `app.post('/api/send', express.json({ limit: '35mb' }), handler)` (a 25 MB attachment is about 33.4 MB as base64). (3) Return 413 JSON `{ error: 'too_large' }` through an error handler for `entity.too.large`.
  - Accept: server tests: 2 MB JSON to `/api/account` gives 413; 1 KB gives the normal status.

- [x] **B9. `scheduled.json` is not git-ignored and has no file mode**
  - Problem: `server/scheduled.json` holds queued mails (recipients, bodies, attachments). `.gitignore` lists `account.json` and the PGP files but not `scheduled.json`, although the Standing rules below say it is covered. The write at `server/index.js:63` has no `mode`.
  - Steps: (1) add `server/scheduled.json` to `.gitignore`. (2) change the write to `fs.writeFileSync(SCHEDULED_FILE, JSON.stringify(scheduledMessages, null, 2), { mode: 0o600 })`.
  - Accept: `git check-ignore server/scheduled.json` prints the path; `grep -n "scheduled" .gitignore` shows the entry.

### Review C. Quality and truthfulness

- [x] **C1. Add CI**
  - Problem: there is no `.github/` directory, so nothing runs the tests on push.
  - Steps: create `.github/workflows/ci.yml` triggered on `push` and `pull_request`, one job on `ubuntu-latest`: `actions/checkout@v4`, `actions/setup-node@v4` with `node-version: 22` and `cache: npm`, then `npm ci`, `npm test`, `npm run test:server`, `npx vite build`. Do not add steps that need secrets.
  - Accept: `python3 -c "import yaml;yaml.safe_load(open('.github/workflows/ci.yml'))"` exits 0 and the first hosted run is green (record its run id in the roadmap).
  - First hosted run: id 42361817038, success (https://github.com/LeonardSchwier/leoposta/actions/runs/42361817038).

- [x] **C2. Add the missing `LICENSE` and fix the project name**
  - Problem: the item "Public GitHub repo + `MIT LICENSE`" below is ticked `[x]`, but no `LICENSE` file is tracked (`git ls-files | grep -i licen` prints nothing). `package.json` is named `evolution-mail` and has no `license` field.
  - Steps: (1) create `LICENSE` with the standard MIT text and `Copyright (c) 2026 Leonard Schwier`. (2) In `package.json` set `"name": "leoposta"` and `"license": "MIT"`. (3) Regenerate the lockfile name fields with `npm install --package-lock-only`.
  - Accept: `test -f LICENSE && node -p "require('./package.json').license"` prints `MIT`.

- [x] **C3. README describes a different project**
  - Problem: `README.md` is titled "Evolution Mail", says `cd evolution-mail`, and lists Zustand as state management. `zustand` is in `package.json` but `grep -rn zustand src` finds nothing. "Local-First: your mail stays on your device" is not explained.
  - Steps: (1) rename to Leoposta everywhere in `README.md`. (2) Replace `git clone <repo-url>` with `git clone https://github.com/LeonardSchwier/leoposta.git` and `cd leoposta`. (3) Remove the Zustand line; run `npm uninstall zustand`. (4) Delete `src/assets/hero.png`, `src/assets/svelte.svg`, `src/assets/vite.svg` if `grep -rn "hero.png\|svelte.svg\|vite.svg" src index.html` finds no use. (5) Add a short "What is stored where" table (see B6).
  - Accept: `grep -rni "evolution" README.md package.json` prints nothing; `npm test` and `npx vite build` pass.

- [x] **C4. Real end-to-end tests (the script exists, the tests do not)**
  - Problem: `package.json` has `"test:e2e": "playwright test"` but there is no Playwright config and no `tests/e2e`. `AGENTS.md` demands E2E.
  - Steps: (1) create `playwright.config.ts` with `webServer` entries starting `node scripts/dummy/imap.cjs`, `node server/index.js` (with `LEOPOSTA_TOKEN=test-token`) and `npx vite preview --port 3000`, `baseURL: 'http://127.0.0.1:3000'`, `retries: 0`. (2) Create `tests/e2e/mail.spec.ts` with three tests: add the dummy account in Settings; the folder list shows INBOX; opening the first message shows its body text. (3) Add a fixture that fails a test on any `console.error` or `pageerror`. (4) Pin `@playwright/test` to an exact version (now `^1.52.0`). Reference: the sibling project `LeonardSchwier/leotheca` has a working suite in `tests/e2e` with this fixture pattern.
  - Accept: `npx playwright install chromium && npm run test:e2e` exits 0 with 3 passing tests; add `npm run test:e2e` as a CI step after C1.

- [x] **C5. Roadmap and rules claim things that are not true**
  - Problem and fix, one line each (change the text only after the matching item above is done):
    - "Public GitHub repo + `MIT LICENSE`" is ticked but no `LICENSE` file exists (fixed by C2).
    - "`MessageView.svelte:11` add URI-scheme forbid + `rel=noopener` hook" is ticked but the hook never runs (fixed by B3).
    - Standing rule says `server/scheduled.json` is in `.gitignore`; it is not (fixed by B9).
    - Attachments item points at `Compose.svelte:153`; the TODO is now at `Compose.svelte:190` (`grep -n "TODO" src/components/Compose.svelte`).
    - Offline item says `sw.js` exists; `public/` contains no `sw.js` (`ls public`). Check `vite.config.ts` for a PWA plugin and correct the sentence to match.
  - Accept: `grep -n "scheduled.json" .gitignore` matches, and re-reading each bullet above against the files shows no false statement.

- [x] **C6. Split `server/index.js` (1425 lines) after A1 and B1 are done** — done 2026-11-07.
  - `server/index.js` is 84 lines of wiring (CORS/auth/JSON/mount/static/413).
  - `server/lib/`: `state.js`, `address.js`, `imap.js`, `dav.js`, `pgp.js`.
  - `server/routes/`: `account.js`, `mail.js`, `calendar.js`, `carddav.js`, `pgp.js`, `send.js`, `idle.js`.
  - New: `server/routes.snapshot.test.js` records the sorted `METHOD path` pairs of `createApp()` in `server/routes.snapshot.json` (35 routes; all preserved from the monolith).
  - Accept (verified 2026-11-07): `npm run test:server` → 17 pass / 0 fail; `wc -l server/index.js` = 84 (< 200).

### Review D. Design system

- [x] **D1. Adopt the Leoforma tokens (the "deferred" condition is met)**
  - Problem: the Standing rules below defer design-system work until a token set is published. `github.com/LeonardSchwier/leoforma` has published tag `v0.1.1` with `tokens.css`, `fonts.css` and `tokens.json`. Its components are Preact, so they do NOT run in this Svelte app: use tokens and fonts only; keep the Svelte components local.
  - Steps: (1) copy the install form from `LeonardSchwier/leotheca` `package.json` (a codeload tarball URL for `refs/tags/v0.1.1` with the integrity hash in `package-lock.json`); do not use a `github:` dependency, its `prepare` step builds on install and breaks offline builds. (2) In `src/main.ts` add `import '@leonardschwier/leoforma/fonts.css'` and `import '@leonardschwier/leoforma/tokens.css'`. (3) In `src/app.css` map each existing CSS custom property to the matching `--ds-*` token (list them with `grep -o "\-\-ds-[a-z0-9-]*" node_modules/@leonardschwier/leoforma/dist/tokens.css | sort -u`). (4) Keep dark mode working. (5) Update the Standing rule to say tokens are adopted and components are not.
  - Accept: `npx vite build` passes; `npm test` passes; a screenshot comparison in light and dark shows the same layout.

## Feature run 2026-11-13 (user-requested)

- [x] **Import mail + WebDAV accounts from GNOME Online Accounts** — done 2026-11-13. Design: `docs/design/goa-import.md`.
  - `server/lib/goa.js`: reads GOA accounts via `busctl --user --json=short` (`org.gnome.OnlineAccounts`, `ObjectManager.GetManagedObjects`), filters to the two provider types that matter here (`imap_smtp`, `webdav`), and fetches each password through GOA's own `org.gnome.OnlineAccounts.PasswordBased.GetPassword(id)` — no keyring-attribute guessing. Linux + native (non-container) only; fails soft (`[]`/`null`/`false`) everywhere else, including the Docker image and non-Linux Tauri builds.
  - `server/routes/goa.js`: `GET /api/goa/accounts` (sanitized list, no passwords), `POST /api/goa/import` (`{goaId, importMail, importDav}`) feeding the existing `addAccount`/`updateAccount`. Both answer `503 {available:false}` when GOA isn't reachable, not a 500.
  - Settings UI: an "Import from GNOME Online Accounts" box, hidden entirely (not shown disabled) when unavailable or empty.
  - **Found and fixed a pre-existing bug this feature was the first to trigger**: `lib/state.js` `updateAccount` blanked every field a partial update didn't mention (because `accountPayloadFrom(body)` defaults missing fields to `undefined`, then the merge spread that over the current record) — importing the `webdav` account right after `imap_smtp` (same email → update, not add) silently wiped `imapHost`/`imapUser`/`smtpHost`/`smtpUser`/`signature`. Fixed by computing the fresh payload from `{...cur, ...body}` instead of `body` alone.
  - Verified against a real `erika@example.test` account (example.test, both GOA provider types) added through GNOME Settings: `GET /api/messages` and `GET /api/calendar/calendars` both succeed against the real servers using the imported passwords, importing both accounts in the order that previously broke it.
  - Tests: `server/lib/goa.test.js`, `server/goaroutes.test.js`, `server/lib/state.test.js` (the regression for the merge bug) — 24 new, all against mocked `busctl` output built from the real introspection, not live D-Bus (CI has no session bus/GOA daemon).

- [x] **PGP key per account + sign/encrypt on send** — 2026-11-14 (branch `feat/pgp-send`).
  - Keys: `server/lib/pgp.js` keeps each account's private key in `DATA_DIR/pgp-keys/<id>.asc`; public keys of others are one keyring (`pgp_publics.asc`, `GET/DELETE /api/pgp/publics[/:fingerprint]`). Decryption uses only the key of the message's account. Unlocked keys are held per fingerprint. Removing an account removes its key.
  - Migration: the old global `pgp_private.asc` is copied to every account without a key (it decrypted all of them before), then deleted after the copies are read back; with no account yet it waits for the first one.
  - Send: `server/lib/pgpSend.js` builds RFC 3156 `multipart/signed` / `multipart/encrypted` (signed inside), encrypted to every recipient key (keyring or an account's own key) plus the sender's own key, so the Sent copy is readable; a missing key is `400 pgp_missing_keys` and nothing is sent; locked key `423 pgp_locked`; each Bcc gets its own ciphertext. `POST /api/pgp/lookup` for Compose. Reading verifies `multipart/signed` too.
  - UI: Compose Sign / Encrypt toggles, live "No PGP key for" hint, passphrase prompt; Settings PGP section per account with the keyring list.
  - Open: scheduled and offline-queued PGP mail are refused (key must be unlocked at send time); public keys from contacts (vCard KEY) are not read yet; drafts are stored unencrypted, and a draft that was saved with decrypted text (after the question) is not asked about again when it is reopened and sent; the Subject is not protected (no RFC "protected headers").
  - Tests: `server/pgpaccounts.test.js`, `server/pgpsend.test.js`, `src/__tests__/composePgp.test.ts`, `tests/e2e-real/pgp-send.spec.ts`.

- [x] **Encrypted attachments (`encrypted.asc`, `.gpg`, `.pgp`) + PDF preview with PDF.js** — 2026-12-02 (branch `feat/pgp-encrypted-attachments`; design `docs/design/pgp-encrypted-attachments.md`, plan `docs/plans/pgp-encrypted-attachments.md`).
  - Wrapper mail: a `multipart/mixed` mail with only an `encrypted.asc` (PGP/MIME without its control part) and an empty or short PGP note opens decrypted like any PGP mail (`findPgpPayload` → `encryptedAscWrapper` in `server/lib/pgp.js`). A real outer text keeps the mail as it is; the file is then decrypted on click.
  - Encrypted files: `isEncryptedFile` (`server/lib/attachments.js`) marks attachments `encrypted` (armored `PGP MESSAGE`, or binary with a session key packet named `.gpg/.pgp/.asc`; signatures and keys are not marked), also inside a decrypted PGP mail. `GET /api/message/:id/attachment/:attachmentId/decrypted` decrypts with the account's key (`decryptFile`, binary, nested layers) and names/types the plaintext (`decryptedFileInfo`); `423 pgp_locked`, `409 pgp_no_key`, `422 pgp_decrypt_failed`, `400 not_encrypted`. The preview asks for the passphrase while the key is locked; its Download saves the plaintext, the list's ⬇ the original.
  - **Fixed, found on the way**: (1) an armored file typed `application/pgp-encrypted` was taken as the PGP/MIME control part, so the file replaced the sender's text and disappeared; the control part must now hold `Version: 1` (RFC 3156). (2) The PDF preview (commit 54e965b) never worked in a built app: the CSP has `frame-src 'none'`, and WebKitGTK has no PDF viewer. PDFs are now drawn by PDF.js (`pdfjs-dist`, devDependency, lazy chunk; worker from `'self'`, WebAssembly off, no annotation layer or scripting) in `src/components/PdfPreview.svelte` (first 50 pages). The CSP is unchanged.
  - Signature and inner attachments: `GET …/decrypted/info` (name, type, size, signature, the attachments of a MIME entity); the preview shows "✓ signature verified" / "✕ signature invalid" / "Signed, unknown key" and lists the inner attachments, each downloaded decrypted via `…/decrypted?part=<n>`.
  - By design: decryption needs the server (the private keys never reach the browser), so it does not work offline.
  - **E2E failures that came with commit 54e965b, fixed on this branch** (that commit changed behaviour without running `test:e2e:real`): (1) **data loss**: Delete/Archive open the next message, so the second click of a double click on the toolbar button, or the auto-repeat of a held `d`/`a`, deleted or archived the next message too. Now the second click of a double click (`event.detail > 1`) and key auto-repeat (`event.repeat`) are ignored; deliberate presses still walk the list (`src/components/MessageView.svelte` `actOnce`, `src/lib/shortcuts.ts` `isKeyRepeat`). (2) Opening a message that another client deleted opened (and marked read) the next one; `deleteMessages(ids, { selectNext: false })` for that case. (3) Tests updated to the requested behaviour: Archive opens the next message; a click on a text attachment opens the preview, ⬇ downloads it (`reading.spec.ts`, `pgp-send.spec.ts`). (4) `calendar.spec.ts` navigation buttons are matched exactly (an event named "Next month thing" matched "Next month").
  - Tests: `server/pgpfiles.test.js`, `server/lib/attachments.test.js`, `src/__tests__/encryptedAttachment.test.ts`, `src/__tests__/encryptedAttachmentView.test.ts`, `src/__tests__/pdfRender.test.ts`, `src/__tests__/destructiveRepeat.test.ts`, `src/__tests__/store.test.ts`, `tests/e2e-real/pgp-attachments.spec.ts`, `tests/e2e-real/actions.spec.ts` (plain PDF and decrypted PDF drawn on the canvas, unlock in the preview, downloads, the server copy unchanged), and the WebKitGTK smoke now opens `square.pdf` and `square.pdf.gpg`.

## Factory cleanup (agentic-pdlc adoption, 2026-12-04)

Existing violations of the `agentic-pdlc` checks, recorded in shrink-only baselines
(`eslint-suppressions.json`, `.factory/baseline.json`) or the Svelte `warningFilter`.
Each item is done when its entries are gone; `npx eslint . --prune-suppressions` and
`python3 <agentic-pdlc>/factory/check_escape_hatches.py --root . --write-baseline` then shrink the files.

- [x] **Timers outside a scheduler** — done: `eslint-suppressions.json` has no entry left. The real periodic work runs through `server/lib/timers.js` and `src/lib/debounce.ts` (`timerModules` in `eslint.config.js`). Component tests use Vitest fake timers or `vi.waitFor`, server tests wait on real state or `pause` from `server/lib/timers.js`, and e2e-real specs and `scripts/dummy/imap.cjs` wait on `expect.poll`, `settled(page)` or the event itself.
- [x] **Svelte `$effect`**: none left (`grep '\$effect' src` finds only a test title); no suppression remains.
- [x] **TypeScript `any`**: none left in `src`, `server` or `tests`; no suppression remains. API responses are typed once in `src/api/index.ts`, tests use typed factories.
- [x] **Fixed sleeps in e2e tests and poll loops with `sleep` in test scripts** — done: the 15 `waitForTimeout` calls wait on `settled(page)` (`tests/e2e-real/settled.ts`: no API request in flight, then a font check and a frame) or on the real stream (`watchIdleReady` / `idleStreamReady` for the "ready" event of `/api/idle`); `tests/stack/stack.sh` (`wait_tcp`), `tests/desktop/run-desktop-smoke.sh` (backend health) and `tests/desktop/tauri-lifecycle.sh` (window opened) wait with the deadline scripts `tests/stack/wait-tcp.mjs`, `wait-greeting.mjs` and `wait-log.mjs`. `.factory/baseline.json` has no `sleep-in-test` entries left.
- [x] **Accepted Svelte a11y warnings** — done: `svelte.config.js` has no `warningFilter`. Backdrops are `role="presentation"` with the dialog role, `aria-modal` and `tabindex` on the dialog itself, mail-body links use a click listener attached to the body, passphrase fields are focused by `focusOnMount` (`src/components/attach.ts`). Guard: `tests/e2e-real/modal-keyboard.spec.ts`, `toBeFocused` checks in `pgp-send.spec.ts` and `pgp-attachments.spec.ts`.
- [ ] **Turn the recurring failure in "CI / e2e-real / Both layouts passed" into a check.** `CI / e2e-real / Both layouts passed` failed in 16 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/49128826685/job/151131983900 - https://github.com/LeonardSchwier/leoposta/actions/runs/49123830900/job/151115814868 - https://github.com/LeonardSchwier/leoposta/actions/runs/49120305526/job/151105036611 - https://github.com/LeonardSchwier/leoposta/actions/runs/49099530611/job/151038393678 - https://github.com/LeonardSchwier/leoposta/actions/runs/49001163652/job/150723324853 factory-key: 18f42f8b18
- [ ] **Turn the recurring failure in "CI / factory / Run LeonardSchwier/agentic-pdlc@v1" into a check.** `CI / factory / Run LeonardSchwier/agentic-pdlc@v1` failed in 16 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/48971370106/job/150622743940 - https://github.com/LeonardSchwier/leoposta/actions/runs/48968600704/job/150613998072 - https://github.com/LeonardSchwier/leoposta/actions/runs/48968590432/job/150613965381 - https://github.com/LeonardSchwier/leoposta/actions/runs/48968517250/job/150613733025 - https://github.com/LeonardSchwier/leoposta/actions/runs/48959874878/job/150586358091 factory-key: 7f8731d553
- [ ] **Turn the recurring failure in "CI / e2e-real (slash) / Real-stack e2e (docker, slash layout)" into a check.** `CI / e2e-real (slash) / Real-stack e2e (docker, slash layout)` failed in 14 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/49128826685/job/151126844599 - https://github.com/LeonardSchwier/leoposta/actions/runs/49123830900/job/151110965565 - https://github.com/LeonardSchwier/leoposta/actions/runs/48977168496/job/150641233914 - https://github.com/LeonardSchwier/leoposta/actions/runs/48970185044/job/150618990489 - https://github.com/LeonardSchwier/leoposta/actions/runs/48959874878/job/150586358128 factory-key: 0ebd6069a9
- [ ] **Turn the recurring failure in "CI / e2e-real (dot) / Real-stack e2e (docker, dot layout)" into a check.** `CI / e2e-real (dot) / Real-stack e2e (docker, dot layout)` failed in 9 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/49120305526/job/151099853115 - https://github.com/LeonardSchwier/leoposta/actions/runs/49099530611/job/151034224733 - https://github.com/LeonardSchwier/leoposta/actions/runs/49001163652/job/150717993011 - https://github.com/LeonardSchwier/leoposta/actions/runs/48803763932/job/150048437122 - https://github.com/LeonardSchwier/leoposta/actions/runs/48799461663/job/150033282274 factory-key: 57f31200e9
- [ ] **Turn the recurring failure in "Security / semgrep / semgrep (maintained JS/TS/Node/secrets rulesets)" into a check.** `Security / semgrep / semgrep (maintained JS/TS/Node/secrets rulesets)` failed in 6 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/48746834847/job/149852489601 - https://github.com/LeonardSchwier/leoposta/actions/runs/48744510796/job/149844664230 - https://github.com/LeonardSchwier/leoposta/actions/runs/48016261975/job/147305938812 - https://github.com/LeonardSchwier/leoposta/actions/runs/48004937629/job/147268775237 - https://github.com/LeonardSchwier/leoposta/actions/runs/47897605896/job/146904288745 factory-key: f83f5bd62c
- [ ] **Turn the recurring failure in "CI / e2e-real / Real-stack e2e (docker)" into a check.** `CI / e2e-real / Real-stack e2e (docker)` failed in 4 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/48144424943/job/147754424427 - https://github.com/LeonardSchwier/leoposta/actions/runs/48139449911/job/147736747700 - https://github.com/LeonardSchwier/leoposta/actions/runs/48127281436/job/147693604431 - https://github.com/LeonardSchwier/leoposta/actions/runs/48032423648/job/147360560160 - https://github.com/LeonardSchwier/leoposta/actions/runs/47903743109/job/146923059596 factory-key: 9e54cab99b
- [ ] **Turn the recurring failure in "Security / npm-audit / npm audit (runtime dependencies)" into a check.** `Security / npm-audit / npm audit (runtime dependencies)` failed in 4 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/48004937629/job/147268776029 - https://github.com/LeonardSchwier/leoposta/actions/runs/47897605896/job/146904288709 - https://github.com/LeonardSchwier/leoposta/actions/runs/47893539050/job/146889880054 - https://github.com/LeonardSchwier/leoposta/actions/runs/47889731803/job/146876401757 - https://github.com/LeonardSchwier/leoposta/actions/runs/47853452357/job/146747955074 factory-key: f09dd0962d
- [ ] **Turn the recurring failure in "Security / gitleaks / gitleaks (full history)" into a check.** `Security / gitleaks / gitleaks (full history)` failed in 3 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/48015643708/job/147303906928 - https://github.com/LeonardSchwier/leoposta/actions/runs/47853452357/job/146747954563 - https://github.com/LeonardSchwier/leoposta/actions/runs/47496680663/job/145601270890 - https://github.com/LeonardSchwier/leoposta/actions/runs/47494849220/job/145595528221 - https://github.com/LeonardSchwier/leoposta/actions/runs/47470791799/job/145518603711 factory-key: a1ec31b400
- [ ] **Turn the recurring failure in "Security / cargo-audit / cargo audit (src-tauri)" into a check.** `Security / cargo-audit / cargo audit (src-tauri)` failed in 3 different pull requests or branches in the last 14 days. A check that keeps failing means agents keep making the same mistake. Read the failed runs below, name the mistake, and remove it at the root, in this order of preference: change the design so the mistake cannot be written, add a lint rule or check with a message that names the fix, add a test. Then clean up every existing instance of the pattern, not only new ones. Failed runs: - https://github.com/LeonardSchwier/leoposta/actions/runs/48004937629/job/147268775500 - https://github.com/LeonardSchwier/leoposta/actions/runs/47897605896/job/146904288690 - https://github.com/LeonardSchwier/leoposta/actions/runs/47893539050/job/146889879480 - https://github.com/LeonardSchwier/leoposta/actions/runs/47889731803/job/146876402393 - https://github.com/LeonardSchwier/leoposta/actions/runs/47853452357/job/146747954969 factory-key: 0baaa00a3c

## Standing rules

- security-audit guidance, B5: `POST /api/pgp/unlock` is throttled since 2026-11-11 (5 attempts per 60 s). `pgp_locked` is returned as `error` inside the message's pgp status; signing on send answers `423 pgp_locked` and Compose asks for the passphrase.

- needs_validation (security-audit guidance, B1): how the Tauri sidecar and frontend share `LEOPOSTA_TOKEN` (the Vite build bakes `VITE_LEOPOSTA_TOKEN` into the bundle; `src-tauri` not reviewed). `?token=` on idle/attachment GETs may reach logs.

- Check this file before starting any feature; update as you go.
- Before merging anything that touches HTML rendering, credentials, or the
  REST API, run at least a guidance-mode `security-audit` pass and record
  any `needs_validation` item here.
- Never commit secrets; credentials live in untracked
  `server/account.json` + `server/scheduled.json` (already in
  `.gitignore` — keep there).
- Design tokens and fonts come from the public package `@leonardschwier/leoforma`
  (release 0.2.0, installed from its release asset, `.npmrc` allows that one
  remote dependency). Its Preact components are NOT used here; keep the Svelte
  components local and map new colours to `--ds-*` tokens, never to raw hex.
