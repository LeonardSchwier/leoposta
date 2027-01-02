# Android jobs with a network condition

## Purpose

Leoposta uses Android JobScheduler for delayed and scheduled delivery, waking snoozed mail and periodic checks for new mail. A job that requires a network must have a matching app permission on current Android. The app already targets API 36. The [Android 14 job requirements](https://developer.android.com/about/versions/14/behavior-changes-14) apply to all three paths.

Declare ACCESS_NETWORK_STATE in the application manifest. Verify the permission in the finished unsigned APK. Keep job persistence, the network constraint and the current user controls. Do not start a connectivity observer, request location, change any endpoint, lower the target SDK or catch a missing permission as a successful schedule. Jobs may wait longer than the requested time under Android power management.

## Registration on an Android device

Use the real JobScheduler and app identity on a disposable emulator with no user accounts. Each path registers its own persisted jobs. Verify the receiving service and required network, the timed and periodic snooze jobs, the mail check interval and a delayed draft that can be withdrawn before submission. Only remove the test account and its own registrations. Record each test separately. Run the tests on API 29 and on an image that enforces the modern job permission.

## Delivery after the mail services return

The outbox and the editor must be able to identify S/MIME text without
enumerating the system certificates. The 30-second hold starts with the
send action. Loading the trust store for an ordinary draft needlessly
reduces the time available to undo it. Resolve the same system trust
anchors on the first certificate check, cache the result for that engine
and keep all existing recipient, usage, issuer and validity checks.
Failure to load the trust store must still fail certificate validation.

Use the same [message and attachment](../contracts/queued-delivery.json) in the PWA, desktop and Android journeys. The Linux client accepts a message while the browser is offline and drains its outbox on reconnection. Android uses its normal 30-second hold and a persisted job with a network condition. A restored local draft already contains the attachment. Type the message and recipient in the normal Android editor with both test mail endpoints disconnected. Use the actual Send action. Verify a single pending job, the encrypted saved draft and an empty SMTP log before restoring both mail routes. Allow the real job to run without forcing execution. Check the original sender, sole recipient, subject, body, attachment bytes, message identity, Sent flags, single submission and empty outbox.

This checks a disconnection while queuing and a recovery before dispatch. Android still requires review after an uncertain submission. Closing a browser connection and disconnecting a mail server exercise different boundaries. Neither test represents a reboot, a radio-level outage or unrestricted delivery through device sleep. The integration environment uses temporary loopback TLS and disposable accounts. No test trust is added to the application.

## Periodic check with monitoring enabled

Android may run a periodic job at any point in its [interval](https://developer.android.com/reference/android/app/job/JobInfo.Builder#setPeriodic(long)). In the real app the user enables monitoring before scheduling the periodic check. If monitoring is disabled or notifications become unavailable, MailCatchUp cancels that check immediately.

Run the registration test under the same conditions as the active app. Require the disposable emulator, an empty account store, permission to notify, monitoring initially off and no old catch-up job. Turn on monitoring for the assertion. Keep all existing constraints, periodicity, identity and cancellation checks. Cancel while still enabled, let the main thread finish callbacks already delivered and restore the original off state and the presence or absence of that setting even after an assertion failure. Do not start the foreground service or connect to a provider in this isolated job registration test. Use the separate real IMAP IDLE journeys for mail delivery.

### Persist the original switch before ending instrumentation

A second process must see the same disabled switch as the first process after cleanup. An in-memory read can pass even if the earlier enabled value is still on disk when the runner exits. A disposable Android 10 device reproduced exactly that sequence after an immediate dispatch of the periodic job. A fresh process read the enabled value, then another start verified the original disabled value after a synchronous write.

Use a test-only [synchronous commit](https://developer.android.com/reference/android/content/SharedPreferences.Editor#commit()) on the instrumentation thread. Preserve a missing key as well as an explicit disabled value. Keep the application setting, normal permission flow and job policy unchanged. The fixture never authorizes or reconfigures mail on a user device. Require the existing empty, authenticated emulator checks. Exercise the job on its own before the storage group starts in a separate process. Keep every assertion in that group.
