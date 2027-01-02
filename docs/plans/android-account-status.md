# Android account status implementation

Start on the combined mail, calendar and contacts tree. Run the clean
baseline before changes. Every step has its own check. Repeat the full
[verification](../../skills/verification.md) on the final tree.

1. Add the examples in [account-status.json](../contracts/account-status.json).
   In `src/__tests__/health.test.ts`, feed each service failure to
   `healthIssues` and assert the stored `linuxIssue`. Run
   `npm test -- --run src/__tests__/health.test.ts`.
2. In `tests/e2e-real/account-health.spec.ts`, check an unavailable
   DAV collection in a configured account. Preserve the resource, its
   version and incoming unread mail. Confirm that checking the account
   sends no mail. Restore access in a finally block. Run
   `npm run test:e2e:real -- account-health.spec.ts` with both layouts.
3. In the Android package `android/app/src/main/java/org/schwier/leoposta`
   add `AccountStatus.kt`. Use the corresponding paths under
   `android/app/src/test/java/org/schwier/leoposta` for `AccountStatusTest.kt`.
   For each shared example check German service labels, independent
   connection results and a separate retry. Reject provider messages
   and secrets in all displayed text. Test nested TLS errors, refusal,
   timeouts, cancellation and scoped counts before connecting the UI.
   Run `android/gradlew -p android :app:testDebugUnitTest --tests '*AccountStatusTest'`.
4. Read the current mail index, queued flags, offline DAV edits and
   scheduled delivery state in `AccountStatusStore.kt`, `OfflineFlags.kt`
   and `Outbox.kt`. Avoid the job registration in `Outbox.list`. Count
   only entries belonging to the current account and do not replay them.
   In `Dav.kt` distinguish refused REPORT access from unavailable
   service. Run `android/gradlew -p android :app:testDebugUnitTest`.
5. Replace the old health loop in `AccountTools.kt` with the independent
   checks from step 3. Use the existing `DavClient`, a cancellable
   screen scope and an active-account check between operations. Show
   the number of saved bodies, waiting edits and unconfirmed outcomes
   separately. Offer **Erneut prüfen** after a result. Run
   `android/gradlew -p android :app:assembleDebug :app:lintRelease`.
6. Use `android/app/src/androidTest/java/org/schwier/leoposta/StatusDeviceTest.kt`
   and `tests/e2e-real/android-status.device.ts` with the real activity,
   device credential, local TLS and private test accounts. In
   `tests/e2e-real/android-device.ts`, change only the requested test
   routes. Compare flags, SMTP delivery and exact remote DAV data
   independently. Register in `playwright.android.config.ts`. Check
   `npx playwright test -c playwright.android.config.ts android-status.device.ts`
   against each layout on a disposable emulator.
7. In `scripts/android-parity-run.test.js`, require both host and real
   device evidence for the relevant accounts and offline features.
   Add the mappings to `docs/android-parity.json` only with their precise
   limitations. Describe the path in `android/README.md`. Run
   `node --test scripts/android-parity*.test.js` and the complete
   native, provider, desktop, browser and release checks.
8. Keep the manual setup form in `Screens.kt` and extract its saved
   values and rejection conditions into `ManualAccount.kt`. Cover
   both transports, duplicate accounts, port limits and invalid host
   syntax in `ManualAccountTest.kt`. Prove manual setup and IDLE arrival
   with the existing launcher test and the corresponding desktop tests.
   Run `android/gradlew -p android :app:testDebugUnitTest --tests '*ManualAccountTest'`.
9. Read only the uncertainty field in `DraftStore.kt` when reporting
   scheduled status, limiting the inspection to 100 indexed entries
   for this account. Verify a missing job stays missing during a check,
   an unresolved attempt stays blocked and a missing Sent copy is
   distinguished. Use the existing device job tests under
   `android/app/src/androidTest/java/org/schwier/leoposta/DeliveryState.kt` with
   `npx playwright test -c playwright.android.config.ts android-local.device.ts`.

10. Recheck a transport with no SMTP AUTH in `AccountStatusTest.kt`.
    JavaMail 1.6.7 can successfully connect without authenticating.
    In `AccountStatusStore.kt` use the negotiated extensions to distinguish
    authenticated and unverified connections. Call the unlock guard before
    opening the read-only Inbox after IMAP connects. Test cancellation
    between these operations and server rejection separately.
11. In `AccountStorageTest.kt`, simulate a committed file moved aside
    by a pending Android write. Exercise a backup without a base, a
    backup plus a partial base, an unfinished first write and a normal
    file. In `AccountStorage.kt` distinguish a passive diagnostic read
    from opening the actual data. Diagnostic reads must leave both files
    unchanged and must report uncertainty when recovery is required.
12. Use the same presence check before regular Android reads in
    `Vault.kt`, `DraftStore.kt`, `OfflineFlags.kt`, `PgpKeys.kt`,
    `Offline.kt` and `Snooze.kt`. Let the framework restore the last valid
    backup when the user opens the data. In `Dav.kt`, `OfflineDavStore.kt`
    and the account checks from step 4, report unavailable status during
    recovery. Add device tests in `VaultTest.kt` and `DeliveryState.kt`
    that compare the original bytes and recovered content. Run the
    focused host tests and all standalone device checks again.

13. Reproduce the JavaMail 1.6.7 exceptions when required STARTTLS is
    missing in `AccountStatusTest.kt`. In `AccountStatus.kt`, show
    separate guidance for the provider's specific SMTP and IMAP errors.
    Do not show server text. Keep authentication failures distinct,
    including an SMTP error with a similar message. Do not retry without
    TLS. Verify the complete diagnostics suite.

14. Give existing accounts a direct **Kontostatus** action in
    **Konten und Ordner**. Exercise that path in `StatusDeviceTest.kt`,
    require the current status to disappear on leaving, then open the
    screen again. In `Screens.kt`, pass the existing account screen action
    through to the mailbox list. Preserve the setup path in
    `CombinedInboxTest.kt` and cover both with the device runner.

15. In `StatusDeviceTest.kt`, after checking both connection states, verify
    that removing a contact copy with pending changes fails. Recheck
    the encrypted files and saved revisions. Discard each synthetic
    change using `OfflineDavBook.discard`, save the resulting revision
    and remove it only once there are no outstanding changes. Keep the
    final screen, outbox and remote mailbox assertions. Run
    `android-status.device.ts` with both mailbox separators.

16. In `StatusDeviceTest.kt`, reproduce an immediate search for the enabled
    account status link while the folder list is still loading. In
    `ScreensJourneyTest.kt` exercise an initially disabled status button.
    Complete the folder request and grant access in separate observations.
    Require that method in `scripts/android-parity-local.js` and
    `scripts/android-parity-local.test.js`. For both openings wait on
    the UI thread for the same account, the Folders page, a settled session
    and current access. Keep the existing enabled matcher and server
    comparisons. Run `node --test scripts/android-parity-local.test.js`,
    the focused device test, and `android-status.device.ts` with both
    mailbox separators, including a delayed IMAP folder response.
