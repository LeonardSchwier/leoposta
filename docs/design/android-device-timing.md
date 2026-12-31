# Android instrumentation on software emulators

The Android 10 device runner uses the default Espresso policies on
accelerated emulators and in CI. On a machine without KVM, a single
Compose frame during a calendar or DAV transition can take longer
than the default resource deadline. The same test can complete at
lower host load. A resource timeout stops the journey before the
server check. Retrying would conceal the missing observation.

Support an explicit local setting `LEOPOSTA_SOFTWARE_EMULATOR=1`.
Reject that setting in CI. The normal named-AVD, emulator, API and
boot checks must still run. Give ADB and Playwright twice the wall
time only in this mode. Mark device reports with the selected mode.

Use the [Espresso policy API](https://developer.android.com/reference/androidx/test/espresso/IdlingPolicies)
inside the test rule. Give the Compose resource 120 seconds to settle
and the master loop 180 seconds. Restore both values after the test,
including on failure. Keep the same UI actions, idle detection,
assertions, TLS checks, caller deadlines and zero retries in both
modes. This does not change the app, account or network timeouts.
