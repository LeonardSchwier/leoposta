# Verify slower Android test hosts

1. Reproduce the default Compose resource timeout during editing
   of a calendar series and a DAV collection. Keep the exact failing
   checks in place. In `AgendaDeviceTest.kt` also bring the weekday
   header into view before scrolling the nested time grid.
2. Test the default, software, invalid and CI settings in
   `scripts/android-parity-timing.test.js`. Implement the bounded
   host profile in `scripts/android-parity-timing.js`.
3. Connect the profile to `playwright.android.config.ts`, the shared
   Android driver and the address, invitation and recovery journeys.
   Preserve the old values and arguments by default. Include the
   selected profile in the evidence metadata.
4. In `android/app/build.gradle.kts` expose the existing test-only
   Espresso library to the test compiler. Apply the idle policies in
   `ComposeRules.kt` only during an explicit software run, then
   restore the previous policies. Document the option and compare
   app inputs and test packages. Rerun the affected device cases and
   the complete checks using the same success criteria.

5. Include the device driver, native Playwright configuration and each
   `android-*.device.ts` file in a strict TypeScript check as part of
   `npm run typecheck`. The current Node configuration only covers Vite.
   In the shared mailbox fixture, represent the successful, non-null
   result of the polling assertion. Test both profiles and the CI refusal.
