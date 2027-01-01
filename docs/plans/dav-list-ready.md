# DAV result rows in Android journeys

Use `android/app/src/androidTest/java/org/schwier/leoposta/` as
the base directory for each Kotlin path below. The failed real
CardDAV case is the first regression record.

1. In `ScreensJourneyTest.kt` put a `LazyColumn(Modifier.height(128.dp))`
   on screen with New enabled. Use a delegated ComposeTestRule that
   inserts more than one screen of rows after the first missed lookup.
   Require a single click on the final matching action. Register
   `ScreensJourneyTest.waitsForDeferredRowsBelowTheViewport` in
   `scripts/android-parity-local.js`. Run
   `node --test scripts/android-parity-local.test.js`.
2. Introduce `ComposeTestRule.davRow(matcher)` in `DavRows.kt`.
   Call `performScrollToIndex(0)`, then `waitUntil(120_000)` for the
   requested item within the lazy list. Read the vertical scroll range,
   advance by at most three quarters of its visible height, and use
   `assertIsDisplayed()` on the single matching item. Run
   `cd android && ./gradlew :app:assembleDebugAndroidTest` and the
   isolated ScreensJourneyTest on a disposable emulator.
3. In `ContactFieldsTest.kt`, `TaskDetailsDeviceTest.kt`,
   `AddressBookTest.kt`, `InviteDeviceTest.kt`, `TaskLockTest.kt`
   and `DavCollectionsTest.kt` replace the one-shot
   projected-list scroll with `compose.davRow(matcher)`. Keep enabled,
   conflict, disabled, cleanup and provider assertions. Verify
   `android-contact-fields.device.ts`, `android-tasks.device.ts` and
   `android-collections.device.ts` on the real device stack. Include
   `android-addresses.device.ts` and `android-invite.device.ts` for
   contact mail and the calendar meeting link. Leave synchronous
   account navigation, mail folders and dialogs as they are.
4. Run both mailbox layouts, the desktop and Android verification gates
   and continuity check. Verify the production APK digest against the
   earlier build before publishing the branch.
