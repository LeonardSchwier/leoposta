# Monitor startup verification

1. Reproduce the cold launch with the real Android 10 activity, system
   credential and the IMAP IDLE observer in
   `tests/e2e-real/android-credential.device.ts`. Preserve the failing
   report separately from the next run.
2. In `MonitorStartTest.kt` exercise channel preparation, duplicate starts,
   quick cancellation, failure during dispatch and recovery after process
   death before implementing the main-thread handoff in `MonitorStart.kt`.
3. In `MailMonitor.kt`, `MainActivity.kt` and `MonitorSettings.kt` use the
   same dispatch path. Post the status before cleanup and permission
   checks. Require permission and the saved switch before reading any
   folders. Keep the current stop and periodic fallback behaviour.
4. In `CredentialLaunchTest.kt` inspect the actual foreground notification
   and test the stop action after receiving a private IDLE alert. Assert
   both the persisted switch and system status. Check that the host sees
   a single delivery, no second read and no second notification.
5. Compile and run the monitor, permission and launcher tests with the
   real device PIN. Run both mailbox layouts and the full verification
   suite. Keep the test timeouts and the Android foreground deadline
   unchanged.

6. Cover an older account lookup returning while a second start is
   pending. Require a current start and permission before loading folders,
   before installing a watcher and before reconnecting. Use the same
   stop path in all three device test cleanup blocks.
7. In `.github/workflows/android.yml` align the throwaway emulator's
   animation settings with the Espresso setup guide. Check the generated
   shell syntax and the Android parity checks. Keep all existing tests.

8. Hold a login failure from one folder selection and save even the
   same folder names again. In `AlertStorageTest.kt` require the ticket
   to stay live and the account to remain enabled. Cover re-enabling
   and account removal in `MonitorStartTest.kt`. Use a per-account
   selection token in `MonitorPlan.kt` for the monitor and catch-up job.
   Compare the selection under the same lock as the pause write.

9. In `MonitorStartTest.kt` stop the catch-up job while a failure
   is pending. Require a stale completion to leave a newer job alone.
   Serialize job invalidation with the failure write in `MonitorJobs`.
   Rerun the monitor and delivery tests and build both debug packages.

10. Pass a second copy of the parameters for the same job ID to
    `MonitorJobs.stop`. Verify that it cancels the running job, while
    a different ID has no effect. Pass the original parameters to
    `end` only from the worker. A worker from an earlier run must
    never finish its replacement.
