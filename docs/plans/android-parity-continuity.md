# Linux and Android continuity implementation plan

Follow the [continuity rule](../design/android-parity-continuity.md). Start with an isolated worktree and record the clean frontend, lint and inventory baseline. Keep bootstrapping support for already published gaps. Avoid changing the release decision or the checks for real devices.

## Catalogue comparison

1. In `scripts/android-parity-continuity.test.js`, import `compareCatalogues(previous, current)` and `compareWithBase(sha, root)` from `scripts/android-parity-continuity.js`. Pass catalogue objects with a `features` array. Use the actual stable ID syntax, nullable explicit `linux` and `android` and optional `androidDevice`. Check the unchanged catalogue, existing partial mappings, missing and malformed fields, duplicate and removed IDs, lost host or device evidence, a new one-sided ID, new two-sided host and device cases and platform equivalent review references. Observe failure with `node --test scripts/android-parity-continuity.test.js`.
2. Implement the comparison as a pure function. Return errors in stable order or throw on invalid input. Require new IDs to carry test references for both platforms. Keep previous host and device coverage separate. Allow replacing cases, improving existing mappings and unchanged old gaps. Reject removing a reviewed exception's review or introducing an unreviewed platform substitute.
3. In a temporary fixture repository created in the Node test, compare the catalogue in the worktree with an exact committed base. Test an unknown, missing, zero, truncated or malformed revision and malformed or missing source data. Use `execFileSync('git', ['show', sha + ':docs/android-parity.json'], { cwd: root })` with a validated full SHA. Read data only. Keep the script small and its messages actionable. Repeat the test, then run the comparison on the current checkout and its real parent.
4. In `.github/workflows/android.yml` fetch the base revision. Invoke the comparison before expensive jobs for a pull request, merge queue or main push. Select the corresponding base SHA from the GitHub event. Keep the existing same-revision execution of named test cases, objecting to skipped and failed tests even when the remaining gaps are informational on porting branches. Run all parity tests.
5. Explain the new feature rule and a local reproduction command in `android/README.md`. Link from `docs/design/android.md`. Preserve the full device and release gate.

## Mail evidence

1. Audit unused existing device, JVM and provider tests against the exact Linux cases in `tests/e2e-real/`. For a candidate, identify the individual assertion in both tests. Mark limited Android coverage explicitly. Never infer UI evidence from a JVM test.
2. Add targeted matching assertions to `scripts/android-parity-run.test.js`, then update the corresponding entries in `docs/android-parity.json`. Use a stable platform-specific case ID that the normal runners already execute.
3. Use sender, recipient and message identity assertions against Dovecot and the SMTP sink for new delivery tests. Use only a disposable account, a fresh Android 10 emulator with a fixture PIN and a test-only trust context. Confirm normal and interrupted submissions independently of the app.
4. Repeat all provider and emulator cases in both IMAP layouts. Verify clean Git revision matching for the device report, desktop cases and host tests. Run the pre-push checks in `skills/verification.md` and obtain independent review. Keep the Android roadmap entry open.

## Recovery journey

1. In `tests/e2e-real/android-recovery.device.ts`, exercise a synthetic account with two sequential instrumented launches. Give the fixture a 16-hex random run ID. Require two different process IDs and a unique completion message per phase. Independently validate the SMTP envelope and each stored message before and after the second launch. Reject missing or duplicate submission records. Run against the older test package to check that missing evidence fails.
2. In `tests/e2e-real/android-device.ts`, add an optional TLS loopback SMTP forwarding port to the existing IMAP forwarder, using the same temporary certificate and independent cleanup for every mapping. Keep emulator identity, version and boot checks. Stop only the app on that emulator between the two launches. Register the new journey in `playwright.android.config.ts`.
3. Use `android/app/src/androidTest/java/org/schwier/leoposta/RecoveryDeliveryTest.kt` with `createEmptyComposeRule()`, the actual launcher, a guarded account and callbacks for submission and restored state. Share the existing credential dialog and test trust helpers with `CredentialLaunchTest.kt`. Use the first process to check both send outcomes and persist the blocked draft. Use the second process to finish and check that the draft was removed. Restore process trust, finish the activity and remove the matching test account on completion or failure.
4. In `scripts/android-parity-run.test.js`, require the matching recovery journey for the Cc and Bcc fields, immediate send, disabling the hold and unacknowledged submission. The regular To recipient is checked within the same journey. Retain all existing host and Linux cases. Update `docs/android-parity.json` only after a failing run. Keep the explicit retry limitation. Run the device journey on the release test copy and debug test build, the shared comparison, and all repository gates.

## Device storage and scheduling checks

In `tests/e2e-real/offline-dav-create.spec.ts`, reproduce an already listed pair of calendars with a newly created event. The previous condition accepted two calendars and zero events. Keep a first sync with empty calendars before adding the event. Rename `listed` to `copiedDavFixtures` and require the expected event count along with the calendar and address book counts, a successful trigger and a completed DAV pass without errors. Apply this to all call sites including the second offline move. Repeat the two cases with the real stack and run the complete suite for both layouts. Do not change wait limits.

1. In `scripts/android-parity-local.test.js` require individual class, method, count and result markers. Use successful, failed, skipped, duplicate and incomplete runs. Compare with a real device result that lacks the new checks.
2. Implement the parser in `scripts/android-parity-local.js` and call it from an isolated Android Playwright test. Keep remote-provider tests in their existing individual journeys. Use a separate device case that deliberately queues a delayed duplicate and proves the recovery check detects it.
3. Exercise the encrypted MIME cache across re-opening, loss of network and invalidation on a disposable account. Check body, attachment and headers. Extend the Linux offline viewer test to show the matching raw headers while Dovecot is stopped.
4. Link only those results that assert the corresponding behaviour. Run the contract and both IMAP layouts with the exact source revision and check that all original tests still run.

## Visible outcomes

1. In `scripts/android-parity-run.test.js`, require the named Linux cases
   and their Android counterparts for visible actions. In
   `scripts/android-parity-local.test.js`, check every new Compose method.
   Run both files with `node --test` before changing the registry. Confirm
   that the missing cases fail independently.
2. In `tests/e2e-real/offline-read.spec.ts`, save a readable message with a
   Message-ID, open it with IMAP stopped, require the thread lookup and
   snooze request to report their specific server failures, check the
   waiting list and restore IMAP in a finally block. Verify the same UID
   and a successful lookup on reconnection. Run against both separators.
3. In `ScreensJourneyTest.kt`, add tests for changing the system theme,
   the reader, and paste selection. In the connectivity cases, close
   an emulator loopback connection before TLS and require evidence of the
   actual connection. Check the visible failure and the absence of a local
   snooze record. Require these results in `scripts/android-parity-local.js`
   and run the complete local instrumentation group.
4. In `SmimeTest.kt`, use the existing temporary PKCS#12 fixture. Check a
   rejected password, the expected certificate and matching address on
   retry. Run the release JVM tests. Compare with the Linux import journey.
5. Exercise the real Linux preference and the conversation it exposes in
   `conversation.spec.ts`, a cancelled paste in `formatted-paste.spec.ts`
   and a local image in `reading.spec.ts`. Check the delivered message,
   underlying server records and decoded image. Run as PWA and desktop.
6. In `docs/android-parity.json`, link only independently demonstrated
   behaviours. Preserve the limits of each comparison. Run the catalogue,
   continuity, device and provider checks, then the verification gate
   against the tested tree. Compare the packaged application inputs
   with the previously tested revision.

7. In `scripts/android-parity-local.test.js`, reject a missing or different
   clipboard fixture name. Implement the check in `scripts/android-parity-local.js`
   and use its arguments only in `verifyDeviceStorage`. Name the disposable
   emulator in `.github/workflows/android.yml` and document the separate
   permission in `android/README.md`. Only write the fixture after the activity
   has focus and confirms an empty clipboard. Clear only its own entry.
8. Require the actual preference change in the conversation test's response
   predicate and verify the response and persisted view.

## Show the change in test mappings

1. Extend the temporary Git fixture in
   `scripts/android-parity-continuity.test.js`. Test two missing pairs,
   a partial pair with an open review, a review without a partial flag
   and complete mappings including a device-only mapping. Reuse cases
   between IDs and cover additional device journeys. Require a comparison
   between six old IDs and seven current ones. The open count must move
   from four to two. Check that rejected comparisons emit no success table.
   Run `node --test scripts/android-parity-continuity.test.js` before
   implementing output and inspect the failing assertion.
2. In `scripts/android-parity-continuity.js`, load each revision once.
   Preserve `compareWithBase(sha, root)` and its result. On CLI success,
   calculate `open = missing + partialPairs + reviewOnly` and render
   fixed Markdown labels with numeric counts. Route the same output through
   `tee -a "$GITHUB_STEP_SUMMARY"` in `.github/workflows/android.yml` with
   Bash pipeline failure propagation. Re-run the Node test and check both
   a successful comparison and an invalid base through the workflow command.
   Compare the counts with the mapped test inventory on disk.
