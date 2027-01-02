# Android mail and calendar plan

Follow [the design](../design/android-mail-calendar.md) and the existing Android workflow. Use a clean worktree, offline dependencies, lint and Vitest before editing. Set `M=android/app/src/main/java/org/schwier/leoposta`, `J=android/app/src/test/java/org/schwier/leoposta` and `D=android/app/src/androidTest/java/org/schwier/leoposta`. Each step starts with the failing checks. Record their scope and outcome in the private work log.

1. In `docs/contracts/mail-calendar.json` record a meeting, a booking, English and German dates and exclusions. Verify the invitation and appointment examples from `server/lib/mailCalendarContract.test.js`. Drive the actual Linux calendar, reader and SMTP with the same data in `tests/e2e-real/mail-calendar.spec.ts`. Check the calendar resources and message at the recipient. Retain the existing invitation and date tests.
2. In `$J/MailAppointmentsTest.kt` test the shared dates, time zone and event identity, boundaries and rejection cases. In `$M/MailAppointments.kt` and helper files tokenize the bounded text, parse safe booking data, preserve local and UTC forms and avoid quoted material. Confirm with `android/gradlew -p android --offline :app:testDebugUnitTest --tests '*MailAppointment*'`.
3. In `$J/InvitationTest.kt` cover an inline and an attached calendar, recipients, wrong method, invalid sender, ambiguous components, defensive limits, cancellation and three replies. Parse through the bounded file and mail codecs. Generate the outbound calendar from a small set of fields. In `$M/Mail.kt` share ordinary TLS and Sent handling. Keep existing mail and offline tests intact.
4. In `$J/InviteCalendarTest.kt` cover the read, preview, confirm and one-shot write flow. Check conditional creation, conflicts, preserving other data and lost receipts. In `$J/InviteDeliveryTest.kt` and the Android device test cover the encrypted receipt store and restart. Keep the receipt and compose draft isolated. In `$M/InviteScreen.kt` add the card, preview, feedback and review to the reader. Confirm the account and unlock state before each operation and after returning from IO.
5. Register `tests/e2e-real/android-invite.device.ts` with the device runner and write `$D/InviteDeviceTest.kt`. Use the real activity, AOSP credential screen, TLS loopback IMAP and SMTP and Radicale. Assert the exact organizer inbox, the calendar, limits, refusal paths and number of requests. Check the build, focused TypeScript, unit and provider tests and require independent review.
6. Extend the stable catalogue and its tests, development version, Android readme and roadmap. Run the pre-push checks in `skills/verification.md` on the final tree. Recheck the engine, native flows, device journeys, desktop smoke, both mailbox layouts and the separately signed install copy. Report the unsigned digest and unsupported cases.

7. Exercise ambiguous MIME parameters, time changes and inconsistent embedded zone definitions in `MailOfferBoundaryTest.kt`. Check the calendar choice separately from SMTP in `InviteConfirmTest.kt`. Use a real Radicale read after each conditional mutation in `android/integration/davLive.java`.
8. Revoke the grant after SMTP accepts a reply and IMAP filing starts in `android/integration/tls.mjs` and `Delivery.java`. Verify one incoming message and zero Sent copies. Verify the pending receipt against changed versions in the host and restart tests. Rerun the whole delivery suite on both mailbox layouts and require each new assertion in the catalogue runner.

9. In `$J/MailOfferBoundaryTest.kt`, simulate a failed read after parsing and check the returned text and actions against the saved bytes. Cover loss of access before confirmation in `$J/InviteConfirmTest.kt`. In `$M/Offline.kt` discard offers on fallback. Verify the original with a read-only IMAP lookup before any reservation or calendar action.
10. Exercise the same loss of IMAP on Linux in `tests/e2e-real/offline-invitation.spec.ts`, the invitation route tests and `invitationCard.test.ts`. Preserve attachments and the offline summary. In the existing Android answer journey remove only its own IMAP forwarding after the confirmation opens. Check the original calendar and delivery counts and reopen the saved mail without live actions.

11. Exercise a stale event confirmation and an unconfirmed reply across a calendar conflict, reopening and archiving in `tests/e2e-real/invitations.spec.ts`. Check the calendar before SMTP and preserve the Sent outcome after a subsequent write failure. Cover partial failures in `server/sendOnce.test.js`, `src/__tests__/invitationCard.test.ts` and `src/__tests__/openMessage.test.ts`. Keep the request ID across attempts in `src/lib/invitationAttempt.ts`. Show the offline status without waiting for calendar discovery. In `server/routes/invitation.js` require a matching preview and strong entity tag for an existing entry.

12. Check the same uncertain delivery after archiving a message without
a Message-ID. Read the source in both folders. Compare the original bytes
in the real journey and test the opaque source digest in
`server/lib/messageView.test.js`. Distinct messages must keep separate
reply histories even when their calendar fields are the same.

13. After losing IMAP in the answer journey, wait for the calendar
control to return while the saved reply and calendar settings reload.
Verify that adding, removing and all three answers are disabled.
Reopen the original offline and confirm that it has no live actions.
Check all three replies and the empty calendar on the server.
