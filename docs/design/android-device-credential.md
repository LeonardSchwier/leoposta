# Returning from the Android 10 device lock

On Android 10 the system may open a separate activity for device credentials.
In 0.3.2-dev that stops MainActivity. The app cancels its own pending prompt,
ignores the result, then launches another prompt on the next start. A user with
a valid PIN cannot reach account setup. Launching the mailbox composable directly
does not exercise this path.

Use the system device credential activity and its result on API 29. Keep the
platform biometric prompt on API 30 and newer. A pending request may survive
an activity stop and recreation. Never save an authentication grant, PIN or
account contents in the request state. Only a matching successful result with
a secure device lock may start reading accounts. Cancellation and launch
failure must leave a usable retry button. Stop clears the visible accounts and
cancels any account read. A new foreground visit requires fresh authentication.

Test the actual launcher with the Android 10 system PIN dialog on an isolated
emulator, then read an unread message from a local Dovecot account. Verify the
server flag independently. After a background visit, cancel the prompt and
check that no message is visible. Retry and recreate the calling activity
while the prompt is active. Verify the replacement exists and the original
system dialog is still in front before confirming. The test runner must
explicitly select an emulator and refuse a nonempty profile. Production code must not contain test accounts,
test trust anchors or any way to skip the system lock.

## No screen lock at all

Android in a container can lack a lock screen of its own. The app then shows
why it cannot ask and lets the owner continue without an app lock. The choice is
a plain preference, excluded from backups. It is honoured only while Android
reports no secure lock and is erased the next time the app sees one. It never
skips an existing lock.

## Background mail on the same connection

Finish the launcher journey by enabling the real monitoring service through
the account menu. Move the activity to the background and wait for the test
process to report that it has stopped. A loopback IMAP relay must also see an
active IDLE command before the host adds a second unread message. Require an
EXISTS response on that connection and one Android mail notification while
the activity remains stopped. Verify the generic title, absence of message
text and secret visibility. Confirm over IMAP that the first UID is read
and the second remains unread. Clean up the monitor, scheduled job, account
and test trust after the run. No host-only check can establish this behavior.

## Link device evidence to the shared catalogue

An `androidDevice` entry in `docs/android-parity.json` identifies an Android
Playwright file and scenario. An `android` entry still names a host test.
If a feature names both, require both. The launcher covers manual account
setup and notification arrival. Each has a corresponding desktop scenario.
For ambiguous submission and an unavailable Sent folder, the transport
assertions cover the provider outcome only. Record these as partial.

In CI, export the device journey from a clean checkout and check the report
against the exact revision in the parity job. An explicitly supplied report
must contain every named device scenario, executed once and passing on the
Android project. A host-only run must continue to show missing device proof.
A passing subset still leaves the overall device requirement for release open.

## Repeating the device check

Use an unlocked, disposable Android 10 AOSP emulator with no accounts, a
six-digit fixture PIN and the launcher visible. Never provide a personal
device credential. Set `ANDROID_SERIAL` to that emulator, `LEOPOSTA_TEST_AVD` to
its exact AVD name, and `LEOPOSTA_TEST_PIN` to the disposable PIN. This is a
dedicated Playwright project because a browser-only runner cannot interact
with the Android system credential screen.

From the repository root, install the matching app and instrumentation builds
on the selected emulator. A separate copy of the release APK and the test APK
signed with the same temporary key also work for the device check.

```sh
android/gradlew -p android :app:assembleDebug :app:assembleDebugAndroidTest
adb -s "$ANDROID_SERIAL" install -r -t android/app/build/outputs/apk/debug/app-debug.apk
adb -s "$ANDROID_SERIAL" install -r -t android/app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk
```

When testing a signed copy of the release, check the installed file against
the copy you intend to use. For a single APK on the dedicated Android 10
emulator, set `TEST_APK` to that signed copy and run the following check.
Keep the unsigned original for distribution.

```sh
(
  set -euo pipefail
  device=(adb -s "$ANDROID_SERIAL")
  package_path=$("${device[@]}" shell pm path org.schwier.leoposta | tr -d '\r')
  [[ "$package_path" =~ ^package:/data/app/[A-Za-z0-9._+=/-]+/base\.apk$ ]]
  installed=$("${device[@]}" shell sha256sum "${package_path#package:}" | cut -d' ' -f1)
  [[ "$installed" == "$(sha256sum "$TEST_APK" | cut -d' ' -f1)" ]]
)
```

To include the device run in the shared comparison, start in a clean checkout
and set `ANDROID_DEVICE_REPORT` to an unused JSON file in a private temporary
directory. Omit this variable for local iteration without exporting evidence.
The device report contains the revision and the Playwright results for the
launcher and the two [DAV file exchanges](android-dav-files.md). Run all
three in the same invocation to produce evidence for parity.

Select a dedicated local stack and its layout. The following commands start
a fresh slash-layout stack numbered 86 and tear down that stack after the test.
Choose an unused number because starting a stack replaces its previous data.

```sh
(
  export E2E_STACK_ID=86 E2E_LAYOUT=slash
  trap 'tests/stack/stack.sh down' EXIT
  tests/stack/stack.sh up "$E2E_LAYOUT" && npx playwright test -c playwright.android.config.ts
)
```

Repeat with the corresponding stack number and `E2E_LAYOUT=dot` for the
second layout. The runner forwards emulator ports 19994 for IMAP and 19995
for DAV to temporary TLS listeners on the host loopback interface. Only the
test process trusts the temporary certificates. Delete the disposable
emulator after testing.

After the device run, keep the same `ANDROID_DEVICE_REPORT` value for
`ANDROID_PARITY_REPORT_ONLY=true node scripts/android-parity-run.js` on
the same revision. The comparison runs the mapped desktop and Android host
tests. During the port it reports incomplete features. A malformed report,
failing test or revision mismatch fails the command. Remove the temporary
report after verification.
