# Native DAV file exchange implementation plan

Follow the [file contract](../design/android-dav-files.md) and [Android plan](android.md). Use a separate worktree with a clean lint and frontend baseline. The Kotlin paths below start at `android/app/src/{main,test,androidTest}/java/org/schwier/leoposta/` in their respective source sets.

## Shared examples and format checks

1. Add `docs/contracts/dav-files.json` and `server/lib/davFilesContract.test.js`. For each example, run `parseVcf` or `splitIcsByUid` and assert the expected literal properties per output resource. Check the rejected card count and round trips. Run `node --test server/lib/davFilesContract.test.js`.
2. Run the same examples in `DavFileCodecTest.kt`. Check the expected group count, stable UIDs, property preservation and CRLF export. Add negative tests for ambiguous containers, invalid UTF-8, nested markers, scheduling requests and file, card and count limits. Observe the missing implementation with `android/gradlew -p android testReleaseUnitTest --tests '*DavFileCodecTest'`.
3. Implement `DavFileCodec.kt` with `parse(kind, bytes)`, `export(kind, documents)` and `existingIds(kind, documents)`. Group related events and preserve nested components. Separate helpers may live in `DavFileCalendar.kt` and `DavFileCards.kt`. Repeat the JVM and Node checks.
4. Reproduce the UTF-8 line length error with `DavFileCodecTest.foldsSupplementaryCharactersByUtf8OctetsOnEveryPhysicalLine`. In `DavDocument.kt` read complete code points in `fold`. Assert each physical line stays within 75 bytes and an unfolded multibyte note is unchanged on the server.

## Complete live snapshots and conditional creation

1. Add `DavFileRemoteTest.kt` with a transport fake. Require a complete matching listing and data response, reject invalid children, changed ETags and missing resources. Assert zero writes for duplicate UIDs, an opaque child and a creation precondition for new UIDs, and no retry on partial failure.
2. Share existing HTTPS execution in `Dav.kt`. In `DavFileRemote.kt` use a depth-one PROPFIND and full REPORT. Validate both sets before exposing any records. Use `If-None-Match: *` and stop after the first uncertain failure. Check `android/gradlew -p android testReleaseUnitTest --tests '*DavFileRemoteTest'`.
3. Add a round trip and a second import to `android/integration/davLive.java`. Verify counts, master and exception identity, fields and no changes to existing rows. Run `android/integration/dav.sh` on a free stack.
4. In `android/integration/dav.mjs` and `android/integration/davLive.java`, serve an HTTP 503 with `Retry-After: 0` and count two PUTs and one DELETE across three user operations. Apply single-use request bodies for PUT and DELETE at `Dav.execute`. Require the new marker in `scripts/android-parity-run.js` and its test.
5. In `DavFileCodecTest.kt` and `DavFileCalendar.kt`, distinguish identical exceptions from conflicting time zones or content. Cover the last confirmed import counts after interruption in `DavFileSessionTest.kt` and `DavFileSession.kt`.

## Native flow

1. Cover wrong-target, cancellation, relocking, stale callbacks and interrupted operations in `DavFileSessionTest.kt`. Bind an in-memory operation to the selected account, type and DAV collection. Implement `DavFileSession.kt` and repeat the JVM tests.
2. Add `DavFileTest.kt` and `tests/e2e-real/android-dav.device.ts`. On an isolated emulator exercise the native actions and document results for vCards and events. Check Radicale state independently, including a second import. Observe failure with the previous screen.
3. Register Android document contracts in `MainActivity.kt` and connect `DavScreen.kt`, `Screens.kt` and `DavFileScreen.kt`. Only show actions for configured contacts and calendars. Require explicit import confirmation. Preflight a live export before requesting a destination. Resume only after authentication. Repeat the device journey under `playwright.android.config.ts`.
4. In `DavPickerTest.kt` open the real Android 10 system picker and invoke `first.recreate()` on the main thread. Wait for the replacement activity behind the picker, cancel the picker and verify the replacement screen receives the cancellation. In `tests/e2e-real/android-device.ts` share emulator selection, TLS setup and teardown with the launcher test.
5. In `verifyDocumentPicker` require a completion message containing the current random run ID. Run the contact case against the earlier test APK to show that a JUnit summary alone cannot pass it. Send the message after successful cancellation and cleanup, then repeat both document journeys.
6. In `DavPickerTest.kt` open the untouched contacts setup screen and require an editable server field. A first run displayed the header but never the form after the login lookup. In `DavScreen.kt` evaluate which sections to display in the composition before the lazy list is built. Repeat the same test and check which fields appear after loading.
7. Enter a direct collection URL without a final slash, verify the confirmed destination and cancel. Check that the account has no saved DAV login. Repeat with an older saved address and require it to remain unchanged on cancel. In `DavDiscoveryTest.kt` cover path preservation, child creation and invalid addresses. Observe failure on the old form. Share the existing directory conversion in `DavDiscovery.kt`, bind the confirmation in `DavScreen.kt` to that exact login and offer an explicit correction for previously saved addresses. Rerun the host and Android document cases.

8. For a saved address without a final slash, verify that **Neu**, contact creation and file exchange are disabled while correction and reading are available. Confirm the corrected address and check that the encrypted login now contains that directory and the write controls are available again. Keep suggested contact creation pending until the correction is confirmed.

9. In `DavFileTest.kt`, after an observed crash in Compose during activity teardown, queue each simulated picker result and deliver it explicitly on a separate idle turn. Assert that the live ticket is launched and no file has been consumed before delivery. Verify that the ticket is gone and the file screen is closed before the activity is destroyed. Repeat contact and calendar cases on the emulator, including the combined clean-revision runs.

10. In `DavFileTest.kt`, suspend a UI effect inside background work, wait for the UI to become idle and then release it. Compare the thread after resumption with Android's main thread. Verify the failure with the original rule. Route the device tests through the shared Compose rules in `ComposeRules.kt` and require both the thread and file checks in each live DAV run. Repeat the other affected device journeys.

11. The device test stopped in `ScreensJourneyTest.kt` on the first `performScrollTo()` call after switching to a standard dispatcher. Reproduce the missing scroll in `DavFileTest.kt` with one bounded semantics action and verify the resulting scroll offset after idle. In `ComposeRules.kt`, run tasks due now on the UI thread during idle checks. Preserve Compose's frame clock, the test timeout and all existing scroll assertions. Run the focused regression, the original setup test and the complete device suite.

12. Reproduce the disabled VCF control in the standalone address check.
    In `DavPickerTest.kt` give the test activity the same DAV access
    state as the file picker scenario before opening `DavScreen`.
    With the original address, writes must remain unavailable even
    with access. After confirming the corrected address, verify the
    enabled controls and revoke access. Verify they are disabled
    again while read-only refresh is still available. Keep the
    separate system PIN, storage picker and real provider journeys.

## Review and release checks

Update `docs/android-parity.json` with the exact executed cases. Wire the device check into `.github/workflows/android.yml` and document local execution in `android/README.md`. Bump the development version in `android/app/build.gradle.kts`. Retain the full parity block. Verify the unsigned APK, run the matched parity command and all repository gates on a clean revision, then obtain independent review. Keep the Android roadmap entry open.
