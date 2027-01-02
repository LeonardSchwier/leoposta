# Check a deliberate resend

1. In `docs/contracts/manual-resend.json` specify one delivery before
   a user decision, two after choosing to send again and one common
   Message-ID. Read the contract from the existing case in
   `tests/e2e-real/send-reliability.spec.ts`. Preserve its assertions
   and additionally compare the received messages and the Sent copy.
2. In `tests/e2e-real/android-recovery.device.ts` and
   `android/app/src/androidTest/java/org/schwier/leoposta/RecoveryDeliveryTest.kt`
   add a second decision after the existing restart and blocked-send
   checks. Require the enabled form, separate user Send action and a
   successful send. Check both actual SMTP submissions and IMAP copies.
   Keep the original close-without-replay journey and teardown intact.
3. In `android/integration/Delivery.java` send two versions of an
   explicitly repeated message on a dedicated local recipient. Check
   the actual server headers, separate parent link and body. Run
   `android/integration/run.sh` on both separator layouts.
4. In `android/app/src/main/java/org/schwier/leoposta/` add
   `Submission.kt`. Use a random UUID and the effective From. Test
   changed recipients, headers, body, formatting, sender and attachment
   bytes with `SubmissionTest.kt`. No value may be computed from an
   inbound Message-ID. Run `:app:testDebugUnitTest --tests '*SubmissionTest'`.
5. Update `DraftStore.kt` to append optional fields to its encrypted
   row after the sender. Resolve a matching submission only from the
   persisted draft for this account. In `DraftStoreTest.kt` cover
   restart, review, duplicate suppression, changed drafts and a new
   message after deletion. Also exercise the staging and undo path
   in `DeliveryState.kt`. Run the standalone device checks.
6. In `Screens.kt`, `Outbox.kt` and `Mail.kt` pass the persisted
   identifier to the existing send and Sent-copy path. Use the same
   resolved profile that was checked before the record was committed.
   Verify `:app:assembleDebugAndroidTest`, local SMTP and IMAP, and the
   complete Android recovery suite.
7. Update `docs/android-parity.json`, the catalog tests and Android
   verification instructions. Independently review and run the complete
   checks before publishing, including the original Linux send paths.

8. Preserve a missing parent Message-ID across restart. In the native
   integration test reuse a folder and UID now pointing to an unrelated
   letter with an ID. Verify a draft whose original parent had no ID
   sends neither an In-Reply-To header nor References. Share the prepared
   draft send path between the editor and the queue so that both use
   only the stored parent values. Keep the existing direct live-reply
   check for callers that request a parent lookup.

Check the fixed **Senden** button in the top bar after scrolling the
draft fields. Require the button to be displayed and enabled before
announcing the unlocked state to the host. Keep both the separate
explicit click and the server-side check for premature delivery in
`android-recovery.device.ts`.

Verify that the accessible Send action starts a new submission in
`RecoveryDeliveryTest.kt`. Use the live activity's `UiSession` and
the real Compose button. On the UI thread, require a ready editor
with no submission in progress and no undo delay. Invoke its click
action and require the transition to sending in the same UI turn.
Only then emit the host checkpoint. Keep the existing check for early
SMTP commands and both mailbox comparisons. Run the separate resend
journey in `android-recovery.device.ts` against both folder layouts.
