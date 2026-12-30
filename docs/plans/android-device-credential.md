# Android device credential return

Use the inline execution plan and the regression-first workflow.
The specification lives in [the design](../design/android-device-credential.md).
Keep the minimum SDK at 29. Use Kotlin, platform authentication and the
Android 10 activity result contract. Use only a disposable PIN on a dedicated AOSP emulator.

## 1. Reproduce the return from the system dialog

- [x] Add `android/app/src/androidTest/java/org/schwier/leoposta/CredentialLaunchTest.kt`.
  Launch MainActivity with an empty vault. Check the system credential window,
  enter the emulator fixture PIN once and require account setup to appear.
  Configure the fictional mailbox, open its seeded message and wait for the body.
  Background the task, cancel the next prompt, verify the inbox is hidden, then
  recreate the activity with the retry outstanding and confirm that prompt once.
- [x] Add `tests/e2e-real/android-credential.device.ts` and
  `playwright.android.config.ts`. Check the emulator identity and API, seed
  an unread message, forward a temporary localhost TLS listener, run only the
  launcher instrumentation and verify the same UID is seen through IMAP.
- [x] Run `android/gradlew -p android :app:assembleDebugAndroidTest` and
  `npx playwright test -c playwright.android.config.ts` against the previous app.
  The UI must report another system credential challenge after one successful PIN.

## 2. Route a single successful result to the account loader

- [x] Cover pending, canceled, duplicate, stale and insecure outcomes in
  `android/app/src/test/java/org/schwier/leoposta/UnlockRequestTest.kt`.
- [x] In `android/app/src/main/java/org/schwier/leoposta/UnlockRequest.kt`
  track a pending request and whether to auto-prompt on resume. A stop arms the
  next visit. Consuming a result suppresses an immediate second prompt.
- [x] In `android/app/src/main/java/org/schwier/leoposta/MainActivity.kt`
  assign a request code to each Android 10 credential intent, accept only the
  matching system result and converge both success paths on one cancellable account loader.
  Close the account view on stop even during a request. Recover from launch errors.
- [x] Bump the Android development version in `android/app/build.gradle.kts`.
  Run `android/gradlew -p android testReleaseUnitTest lintRelease assembleRelease`,
  the dedicated Playwright journey and a fresh signed test copy of the release APK.
  Check a canceled prompt, a return from background, normal delivery, missing
  SMTP confirmation and IMAP notifications. Keep the distributed APK unsigned.

## 3. Keep the local transport checks repeatable

- [x] Include the verified SMTP and IMAP cases in `android/integration/Delivery.java`.
  Cover refused recipients, loss of confirmation, missing Sent folder, attachment
  limits and reply threading. Assert per-folder counts on the real server.
  Run `android/integration/UntrustedCertificate.java` from
  `android/integration/tls.mjs` in a separate JVM before enabling the fixture
  trust store. Require both IMAP and SMTP to reject the unknown issuer.
  Run `android/integration/run.sh slash` and `android/integration/run.sh dot`.
- [x] Require each new completion marker on both layouts in
  `scripts/android-parity-run.js`. Run `node --test scripts/android-parity-run.test.js`
  with each result omitted in turn. No host-only result establishes device parity.

## 4. Verify background notifications with the real launcher

- [x] In `tests/e2e-real/android-credential.device.ts`, require an observable
  background transition and IMAP IDLE before injecting one unread message.
  Require EXISTS on the same connection. Fail if the previous instrumentation
  completes without these signals. Verify the two UIDs and both read flags.
- [x] In `android/app/src/androidTest/java/org/schwier/leoposta/CredentialLaunchTest.kt`,
  enable monitoring through the account menu, background the activity and
  check a generic Android notification with secret visibility. Stop monitoring
  and remove the test account. Run `npx playwright test -c playwright.android.config.ts`
  against both layouts and update `android/README.md` and the CI summary.

## 5. Match desktop and device results

- [x] In `scripts/android-parity-run.test.js` and `scripts/android-parity.test.js`,
  reject stale, missing, ambiguous or skipped Android device results and a
  host-only substitution. Check partial coverage still blocks full parity.
- [x] Add support for device reports to `scripts/android-parity-run.js` and
  `scripts/android-parity.js`. Export Playwright JSON with the checkout
  revision from `playwright.android.config.ts` in the Android workflow.
  Map the launcher, SMTP confirmation loss and missing copy scenarios in
  `docs/android-parity.json`.

## 6. Verify and review

- [x] After a successful device run, add the launcher journey to the existing
  Android emulator job in `.github/workflows/android.yml`. Only the fresh CI
  emulator may receive a generated fixture PIN. Exercise the same launcher
  path locally on both layouts and document the local command in
  `android/README.md` and `docs/design/android-device-credential.md`.

## Checks on each candidate revision

Run `node --test scripts/android-idle.test.js scripts/android-parity*.test.js`
and verify the full matched report from a clean checkout as described in the
design. Run the repository verification gate, check both IMAP layouts,
inspect the resulting unsigned APK and review lifecycle, cancellation,
recreation, concurrent callbacks and retry behavior. Document evidence and
outstanding device scope with each submission.
