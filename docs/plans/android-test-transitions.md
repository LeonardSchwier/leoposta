# Test the connection handoff

1. Reproduce the interrupted three-port change on the existing
   `android-status.device.ts` journey. Check the bridge process log and
   the driver trace separately. Record the status and the interrupted
   request without storing a device or account identifier.
2. Run `node --test scripts/android-parity-transition.test.js` before and
   after adding `deviceTransitions(signals, disconnect, connect)` to
   `scripts/android-parity-transition.js`. Require ordered and completed
   steps. Include delayed operations, failed transitions and cleanup.
3. In `tests/e2e-real/android-device.ts`, serve only the current run's
   transition on a dedicated local HTTPS relay. A POST at the root
   with the expected step must return 204 only after a successful
   transition. Reject incomplete sequences. Keep checking the
   instrumentation markers and actual IMAP, SMTP and DAV effects.
4. Add `DeviceDav.transition(value)` to the Android test sources. Post
   the existing marker with its run value using the fixture TLS context.
   Call it before the socket checks in `CopiesDeviceTest.kt`,
   `FolderOrderDeviceTest.kt`, `StatusDeviceTest.kt` and
   `InviteDeviceTest.kt`. Compile the test APK and run
   `npm run typecheck`.
5. Exercise the status, copies, invitation and order journeys against
   both real folder layouts. Verify the service stays available, the
   disconnected ports refuse connections and restored ports work.
   Run the full repository checks on the final tree.

6. Reproduce cancellation during server inspection and during the first
   of two port updates in `scripts/android-parity-transition.test.js`.
   Use `changePorts(signal, ports, update, inspect)` to stop waiting for
   an abandoned inspection. Await a port update already in progress so
   it can be removed, then skip the remaining updates. Cancel on a
   closed control response or when the step times out. Propagate the
   signal to the inspections in `android-order.device.ts`,
   `android-status.device.ts` and `android-copies.device.ts`. Check the
   remaining device time before every probe and the total duration
   after the last probe. Run all Android test driver checks again.
