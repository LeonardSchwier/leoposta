# Read-only calendar subscriptions

The [design](../design/calendar-subscriptions.md) and
[shared examples](../contracts/calendar-subscriptions.json) specify the
customer-visible rules. Each check below uses synthetic data. Run the
two device checks on disposable Android emulators with a screen lock.

## First prove the differences

1. Put the versioned examples in `docs/contracts/calendar-subscriptions.json`.
   Confirm the same values reach Vitest, Node, Android and Playwright.
   Check with `node -e "const f = require('./docs/contracts/calendar-subscriptions.json'); require('assert').equal(f.refreshMs, 3600000)"`.
2. In `server/lib/subscriptions.test.js`, add
   `assert.throws(() => checkCalendar(f.invalid), SubscriptionError)`
   and `assert.equal(checkCalendar(f.empty), f.empty)`. Add a case with
   an unterminated event. Use a clock and `prime(id, f.empty)`. Prove
   a hit at `start + f.refreshMs - 1`, one request exactly one
   millisecond later, reuse for an hour from completion and a warning
   with the old events after a truncated response. Run
   `node --test server/lib/subscriptions.test.js` before the change.
3. Create `tests/e2e-real/calendar-feeds.spec.ts`. Listen only on
   `127.0.0.1` at `calendarSubscribePort()`. Count GETs per path and
   reject credentials. Use the authenticated request fixture to add
   nine calendars. Assert 422 on an incomplete tenth, no new record,
   add the same address via webcal in the UI, show a read-only event,
   reopen with one less network call than API reads, rename and confirm
   removal. Assert 409 on eleven before provider access and prove the
   freed slot is reusable. Scope cleanup to test IDs. Use the shared
   names and UID with the browser's current day. Run
   `npm run test:e2e:real -- calendar-feeds.spec.ts` in both layouts.
   In `tests/e2e-real/calendar-subscribe.spec.ts` use the existing
   invalid-address journey to return `f.invalid` from the provider.
   Check for the specific failure, the unchanged input and no added
   subscriptions. Keep the existing response checks in place. Run
   `npm run test:e2e:real -- calendar-subscribe.spec.ts` as well.
4. Add `android/app/src/test/java/org/schwier/leoposta/CalendarLibraryTest.kt`.
   Test a fake file store, clock, account identity and downloader.
   Require `list().isEmpty()` after the initial error and an unchanged
   previous snapshot after a failed index write. Use barriers inside
   download to simulate deletion, rename, a competing add, key rotation
   and cancellation. Check fresh, stale, missing and malformed copies,
   a complete empty calendar, the exact hour and the eleventh entry.
   Run `cd android && ./gradlew :app:testReleaseUnitTest --tests '*CalendarLibraryTest'`.
5. Add `android/app/src/androidTest/java/org/schwier/leoposta/FeedDeviceTest.kt` and
   `tests/e2e-real/android-feeds.device.ts`. Use
   `DeviceDav(compose, "feed").launch(account, login, DavKind.Event)`.
   In `tests/e2e-real/android-device.ts`, add
   `{ name: 'FeedDeviceTest', port: 'tcp:19969', certificate: 'feedCert', feed: Forward & { port: 'tcp:19968' } }`
   and `if ('feed' in test) endpoints.push(test.feed)`. Supply the
   clock and the independent HTTPS client only in androidTest. Require
   zero calls on cancellation, rejection and retry, renamed first event,
   a hit before one hour, the new event exactly at one hour, stale data
   with a warning and confirmed removal. Check the original empty DAV
   collection on the server. Verify with
   `npm run test:e2e:real -- android-feeds.device.ts` using the device project.
   Add a separate capacity journey in those same test files. Route
   `-e feedCapacity true` only in this scenario. Seed nine encrypted
   copies through the same library with the valid empty fixture, then
   enter an HTTPS address for the tenth calendar in Compose. Require
   exactly one GET on the test provider, ten entries after reopening,
   no form at capacity and no GET for an eleventh addition. Remove
   the tenth and require the enabled form and nine remaining entries.
   Before and after this journey verify that Radicale has no events.
   Only remove the test account's subscriptions during cleanup.

## Implement and verify the rules

6. In `server/lib/subscriptions.js` make `checkCalendar` validate a
   complete envelope and balanced events before accepting an empty or
   partial response. Preserve existing limits, error type, BOM and
   valid folded lines. Re-run the Node and real Linux checks above.
7. In `android/app/src/main/java/org/schwier/leoposta/CalendarLibrary.kt`
   introduce `CalendarLibrary(files, clock, download, checkActive)`
   and a result with `feed`, `events` and `stale`. Validate before
   downloading. Outside the lock run `subscribedEvents(text)`, then
   under the lock recheck identity, selection, capacity and address.
   Write a new UUID and publish the index before discarding the old
   file. Keep failures visible and rethrow cancellation. Run the JVM
   checks above.
8. Adapt `android/app/src/main/java/org/schwier/leoposta/DavSubscriptions.kt`.
   Keep the existing directory, index and account encryption. In
   `android/app/src/main/java/org/schwier/leoposta/Vault.kt` extract the existing account row
   lookup as `accountKeyId(context, account)`. Under the same Vault
   lock check the identifier before and after the network round trip.
   A removed and re-added account has a new identifier. In
   `android/app/src/test/java/org/schwier/leoposta/CalendarLibraryTest.kt` simulate an exception
   after the index has reached storage. Verify the target is retained
   if the index points at it or its status is uncertain. Verify new
   copies before publication, re-read the encrypted index after commit
   and only delete a failed target when it is demonstrably unreferenced.
   Keep the file order and support previously stored four-field entries.
   Run the same filtered JVM tests from step 4. In
   `server/lib/calendarSubscriptionsContract.test.js` and
   `android/app/src/test/java/org/schwier/leoposta/CalendarLibraryTest.kt`, apply the same
   `examples` from the JSON contract. Match the Linux name fallback
   when no local name is provided. Use `FileProperty` and the existing
   DAV text decoder from `android/app/src/main/java/org/schwier/leoposta/DavDocument.kt` for
   X-WR-CALNAME. Verify the name and host fallbacks on Android and
   make the tenth Android subscription use the provider's title.
   Run `node --test server/lib/calendarSubscriptionsContract.test.js`
   and repeat the two device checks from step 5.
   Use
   `CalendarSource(clock, fetch)` in a ViewModel with production
   defaults. Wire `DavSubscriptions(context, account).library(source)`
   to the encrypted file operations. Verify with
   `cd android && ./gradlew :app:testReleaseUnitTest :app:lintRelease`.
9. In `android/app/src/main/java/org/schwier/leoposta/DavCompose.kt` and a dedicated
   `android/app/src/main/java/org/schwier/leoposta/CalendarSubscriptions.kt`, publish the form
   and newest items first, show only host and local name, guard actions
   while busy, open the exact returned identity and show an explicit
   stale warning. Keep errors distinct from an empty month. Support a
   local rename and confirmed deletion. Check the 4096-character
   limit before and after URL encoding, hold the checked HttpUrl in
   the confirmation dialog, and keep errors and progress visible
   above the scrolling list. Cover a long Unicode address in the JVM
   tests from step 4. Require the same public host and webcals cases
   as Linux in `DavSubscriptions.kt`. Expose the checked `DavFeed.host`
   for the list. Disable opening a disallowed legacy record and keep
   its remove action. Cover both paths in `CalendarLibraryTest.kt`.
   Preserve navigation, date and
   cancellation boundaries. Run the device check in step 5.
10. Update `docs/android-parity.json` for subscribe-ics, subscribe-webcal,
    read-only, subscription-limit and refresh. Reference actual journey
    names. In `scripts/android-parity-feeds.test.js` require both
    real device journeys even with green host tests. Remove one proof
    at a time and require the affected feature IDs to fail. Check
    that opening a fresh entry only reads the stored copy in
    `android/app/src/test/java/org/schwier/leoposta/CalendarLibraryTest.kt`. Keep any
    unmatched scope visible. Check
    `node --test scripts/android-parity*.test.js`. Update
    `android/app/build.gradle.kts`, `android/README.md` and `ROADMAP.md`
    after verifying the flows. Run all gates from `skills/verification.md`
    plus the Android and parity checks before sending the change.

## Additional dates and leaving during a download

- Add the following checks after the first calendar implementation.
  In `android/app/src/test/java/org/schwier/leoposta/CalendarLibraryTest.kt` use a 09:00
  start with an additional 15:00 occurrence on the next day. Require
  `assertEquals("2027-02-11 15:00:00", extra.subscriptionStart())`.
  Include all-day, UTC and ordinary repeats. Cancel a read after its
  request is registered. Require `call.isCanceled()` before releasing
  the worker. A cancellation during a truncated download takes precedence
  over parsing. Run `cd android && ./gradlew :app:testReleaseUnitTest --tests '*CalendarLibraryTest'`.
- In `tests/e2e-real/android-feeds.device.ts`, retain the all-day event.
  On refresh add a timed event with an additional occurrence. End with a
  fifth HTTPS response held open after one byte. In
  `android/app/src/androidTest/java/org/schwier/leoposta/FeedDeviceTest.kt` check the displayed extra
  time after refresh and on stale fallback. Wait for the partial response
  then return to the calendar and require the call to be cancelled, no
  published copy and an unmodified CalDAV calendar. Run
  `npx playwright test -c playwright.android.config.ts android-feeds.device.ts`.
- In `android/app/src/main/java/org/schwier/leoposta/CalendarLibrary.kt` format the actual
  additional occurrence time and check for cancellation before parsing.
  Pass the running call from `android/app/src/main/java/org/schwier/leoposta/DavSubscriptions.kt`
  to the current coroutine in `android/app/src/main/java/org/schwier/leoposta/CalendarSubscriptions.kt`.
  Use `invokeOnCancellation { call.cancel() }` as in the DAV contact
  picker. No activity or request handle belongs in the persistent store.
  Rerun the host and device checks above.
