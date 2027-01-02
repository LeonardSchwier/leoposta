# An editor that outlives its offline draft

Use the [delivery design](../design/calendar-draft-delivery.md). This
is a follow-up to the full desktop failure in the current calendar branch.
The worktree has passed lint and the baseline unit tests.

1. Add a separate case in `tests/e2e-real/dav-replay.spec.ts`. Preserve
   the current second-move case. Seed Home, Work and Team. Use
   `command('stop-dav')` with `finally` to queue a move to Work. Open
   the pending Work event, enter a revised title and select Team. While
   the dialog is open, `POST /api/offline/sync` and await both
   `pending: 0` and `failed: 0`. Verify with `dav.list` that Home
   is empty and Work has the exact first edit. Click Save. Capture the
   actual PUT and require a matching source, empty source ETag, displayed
   revision and successful response. After sync require only the final
   edited resource and a byte-identical bystander. Run
   `npm run test:e2e:real -- dav-replay.spec.ts -g 'while the editor'`.
2. In `tests/e2e-real/calendar.spec.ts`, for the two successive
   "Event updated" messages in the weekly-to-monthly journey, call
   `app.waitForResponse(r => r.request().method() === 'PUT' && new URL(r.url()).pathname === '/api/calendar/event')`
   before pressing Save. Require success and closure of the editing
   dialog as well as the existing toast and server assertions. Use the
   same helper for any equivalent repeated save. Run
   `npm run test:e2e:real -- calendar.spec.ts -g 'weekly Mon/Wed'`.
3. Exercise delivery and replay in
   `server/lib/offline/davOps.test.js`. Seed `sourceCopy(tmp())`,
   call `queueSave(s, moveRequest())` and `await flush(s, origin())`.
   Confirm the local draft version and provider ETag only for that
   submitted resource. Reject stale, missing, weak, unverified, wrong
   path or UID and pending or failed revisions. In
   `server/lib/offline/store.test.js` simulate the original schema
   without either verification column. Require the data and queue to
   survive with no proof for legacy data. Run
   `node --test server/lib/offline/{davOps,store}.test.js`.
4. In `server/lib/offline/store.js` add
   `published_draft INTEGER NOT NULL DEFAULT 0` to existing databases,
   reset the flag on replacement and read only published verified rows
   by exact source path and collection. In `server/lib/offline/davOps.js`
   set the flag only after a conditional calendar creation with its
   own strong returned ETag. In `server/lib/offline/davQueue.js` check
   the identity, version and operation state. Re-run step 3.
5. Exercise the conditional check in
   `server/lib/offline/davDelivery.test.js` using real stores and
   controlled asynchronous completions. Refuse a changed provider,
   changed local row, account switch or lock while the request is
   pending. In `server/lib/offline/davDelivery.js` recheck before
   committing and pass the proven tag into the existing queue methods.
   In `server/routes/calendar.js` handle an editor's explicit empty
   version after a completed local creation for edits, moves and deletes.
   Preserve error, account lock, cache and conflict boundaries. Run
   `node --test server/lib/offline/davDelivery.test.js server/offline.dav.route.test.js`.
6. Repeat steps 1 and 2, the entire DAV replay file in both layouts and
   both clients, then the full pre-push suite. Keep new features and
   failed cases visible in the verification report.
7. In `server/offline.dav.route.test.js`, verify that a missing query
   version cannot consume a submitted draft. Reject the missing query
   before GET, even with exact contents, and compare the unchanged queue.
   An explicit empty `etag=` and exact local revision can proceed only
   after the conditional GET. Check that the stored DELETE keeps the
   strong version. In `src/__tests__/calendarDraftVersion.test.ts`
   require the editor's empty version to be distinct from an omitted one.
   In `server/routes/calendar.js` require `req.query.etag === ''` on
   the delivery path and in `src/api/index.ts` serialize the empty
   version for an explicitly unversioned draft. Keep normal requests
   unchanged. Run `node --test server/offline.dav.route.test.js` and
   `npm test -- calendarDraftVersion.test.ts`.
8. In `tests/e2e-real/draft-changes.spec.ts`, exercise the other
   two commands with the offline editor open during first delivery.
   Require a successful update and removal, the exact version marker,
   conditional queueing and unchanged unrelated resources in Radicale.
   Run `npm run test:e2e:real -- draft-changes.spec.ts`.
9. In `tests/e2e-real/dav-replay.spec.ts` the real background timer can
   deliver both operations before the client reads the pending count.
   In both rejected intermediate calendar cases, wait at the test
   gateway for a write while keeping reads live. Require the exact
   counts before and during the write. Release it and check the final
   provider state. Release both requests on teardown. Run
   `npm run test:e2e:real -- dav-replay.spec.ts` on both layouts.
