# Test Android folder order

1. Add a shared fixture at `docs/contracts/mailbox-order.json`. Drive
   the existing Linux date-order case with an additional long, dated
   mailbox in `tests/e2e-real/reading.spec.ts`. Preserve its earlier
   boundary checks. Verify visible ends and unchanged IMAP rows.
2. In `tests/e2e-real/android-order.device.ts` and
   `android/app/src/androidTest/java/org/schwier/leoposta/FolderOrderDeviceTest.kt`,
   use the production launcher, the test-only loopback certificate and
   the real UI. Check lazy composition, accessible ordering, paging
   in both directions and the actual server state. Register the
   journey in `playwright.android.config.ts` and Android test transport.
3. Reproduce the wrong starting point over the TLS test stack with
   `android/integration/Delivery.java`. In `FolderOrderTest.kt` test
   the IMAP read range, saved headers, exact page boundaries and
   stable ordering across the same shared cases.
4. Implement the range choice in `FolderOrder.kt` and `Mail.kt`.
   Keep the default API for existing callers. Separate offline order
   in `Offline.kt` and select the requested end of a manual copy.
   Preserve identity and rule processing when the user changes order.
5. Wire the order and successful page size into `Screens.kt`,
   `Commands.kt`, `KeyboardList.kt` and `InboxList.kt`. A failed
   order change leaves the list and button direction usable. Preserve
   local and remote search, account isolation and keyboard selection.
6. Extend the catalogue checks, account for the new native proof in
   CI, document the scope and verify real Linux, Android, offline
   and transport cases. Review before merging with the release work.

7. In `FolderHeadersTest.kt` reproduce the missing page, overlapping
   read and star updates, different UIDVALIDITY, same-size mailbox
   replacement and old newest-only snapshots. Make the encrypted
   automatic list a single set of ranges in `FolderHeaders.kt`,
   using the count and last message identity from `Mail.kt`.
   Treat a missing requested range as an offline error. Re-run
   `android-order.device.ts` with real IMAP disconnects before
   paging and after a star changes on the server.

8. Reproduce an offline relaunch after a delivery during oldest-first
   reading. Verify exactly which header positions are requested in
   `FolderHeadersTest.kt`. Use a single read-only session for the
   requested window and the recent startup window. Reuse its newest
   identity in the inbox rules. Verify no duplicate header fetches,
   spurious flag changes or additional body reads.
