# Android offline mail selection

Use the clean worktree for this change and the [design](../design/android-mail-copies.md).
Run `npm run lint` and `npm test -- --maxWorkers=1` before editing the source.
Use `M=android/app/src/main/java/org/schwier/leoposta`,
`J=android/app/src/test/java/org/schwier/leoposta` and
`D=android/app/src/androidTest/java/org/schwier/leoposta`.
Record the failing check and then the successful check for each part.

1. Add `docs/contracts/mail-copy.json`. Read it from
   `server/lib/offline/scope.test.js`. Drive the actual window and folder
   choices in `tests/e2e-real/offline-scope.spec.ts`. Check the leftover
   boundary day, the Archive folder and the source mailbox after every
   replacement. Use `node --test server/lib/offline/scope.test.js`.
2. Fix `server/lib/offline/scope.js` to clamp an overflowing UTC day to the
   target month's final day. Check the real Linux fixtures against both
   namespace layouts, including dates on either side of the boundary.
3. Define `MailCopyScope`, `MailCopyFolder` and `MailCopyIndex` in
   `$M/MailCopyIndex.kt`. Use strict bounded records with encrypted storage
   outside the codec. In `$J/MailCopyIndexTest.kt` exercise the contract
   dates, identity, counts, limits and malformed data before the implementation.
4. Test `$M/MailCopyTransfer.kt` with `$J/MailCopyTransferTest.kt`.
   Simulate mixed folders, message sizes and failure between pages. Read
   server envelopes and sizes in bounded batches via `$M/MailCopyImap.kt`.
   Verify stable identity and stop when the connection is lost. No STORE
   or implicit full-body search.
5. Test generation and mailbox separation, lock, failed staging, tampering
   and removal in `$D/CopiesDeviceTest.kt`. In `$M/MailCopyStore.kt` put
   only complete immutable generations behind an authenticated current
   index. Give each record a distinct authenticated context. Keep at least
   256 MiB free and cancel safely on a write or verification error.
6. In `$M/Offline.kt` route the existing network fallback to one complete
   generation. Preserve the existing transient cache for accounts that have
   never selected a copy. Remove the replacement and old mail cache on local
   clearing. Preserve pending flag edits. Check body and metadata-only
   messages separately and avoid creating read changes for unopened mail.
7. Replace the ad hoc copy loop in `$M/OfflineCopy.kt` with a scoped
   transfer. Include account, date range, folder selection, encrypted storage
   totals, pause, stop, confirmation, replacement and clear. Pass the
   current grant from `$M/Screens.kt`. Verify cancellation on Home and
   relock in `$D/CopiesDeviceTest.kt`.
8. Register `tests/e2e-real/android-copies.device.ts` in
   `playwright.android.config.ts` and use the local TLS loopback fixture
   in `tests/e2e-real/android-device.ts`. Check live mail before and after
   offline use. Run the device cases using a disposable emulator with a
   screen lock. Verify no synthetic account remains.
9. Record live journeys and Android host cases in `docs/android-parity.json`,
   checked by `node --test scripts/android-parity*.test.js`. Update
   `android/README.md`, `android/app/build.gradle.kts`, `ROADMAP.md`
   and the Android CI job. Run all Android host tests and the release
   checks from `skills/verification.md` before submission.

10. Check the Linux reader before and after the body response in
    `src/__tests__/appOpenUnread.test.ts` with the DOM test environment.
    Use `tests/e2e-real/offline-large.spec.ts` to append more than 100 MiB
    on Dovecot without fetching the body again. Disconnect IMAP and verify
    the missing-body response, unread row, count, pending queue and
    original flags after reconnect. Fix `src/App.svelte` to accept the
    backend's read state only after the load completes.
11. In `$J/MailCopyStoreTest.kt`, reopen a copy while a writer stops.
    Confirm the saved scope stays visible and a committed replacement
    is picked up. In `$D/CopiesDeviceTest.kt`, ensure that no stale
    list, header or attachment survives removal or locking the app.

12. Hold a real response in `tests/e2e-real/actions.spec.ts` while
    applying the star and read shortcuts. Compare the row, unread badge
    and Dovecot flags after release. Cover refused star changes, quick
    repeated shortcuts, a folder change and identical UIDs in two accounts
    in `src/__tests__/appOpenUnread.test.ts`. Preserve the other confirmed
    flags when rolling back in `src/lib/messageActions.ts`. Rebuild both
    clients and compare against live IMAP again.

13. Reproduce the stale flags after an acknowledged edit and another
    list fetch in `OfflineFlagsTest.kt`. Carry the generation with
    rows from `MailCopyStore.kt` through `Offline.kt`. In
    `OfflineFlags.kt`, remember changes relative to the matching
    snapshot. Reopen the encrypted records in `OfflineTest.kt` after
    switching between two equally sized sets of changes.
14. In `CopiesDeviceTest.kt`, open and star a local message with
    IMAP disconnected. Check the original bytes and flags from a
    separate client before reconnecting. Refresh twice and disconnect
    again. Compare the saved state in the app with the final IMAP
    message. Require this fourth journey in the parity catalog.
15. Reproduce the twelve-month mismatch from the last day of December
    in server/lib/offline/scope.test.js. Derive dates in one test-only
    fixture in server/fixtures/mailCopy.js, using the existing boundary
    examples. Check exact totals before and after the date change, plus
    leap day and shorter target months. In tests/e2e-real/helpers-mail-copy.ts
    use that same data to append all five messages. In android-copies.device.ts
    and CopiesDeviceTest.kt check the recorded start time of each copy
    and its exact expected count on both sides. Retain the five original
    totals on the seed day and every content and provider assertion.
    In offline-scope.spec.ts reserve one uninterrupted UTC interval
    before the browser example begins. Keep the existing action and
    assertion timeouts. Run the server scope tests and both live layouts.
