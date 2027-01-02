# Showing the scope of a mail signature

Use the Android main, test and androidTest packages under
`android/app/src`, each ending in `java/org/schwier/leoposta`.
Follow [verification](../../skills/verification.md) on the final tree.

1. Add [mail-signatures.json](../contracts/mail-signatures.json).
   In `src/__tests__/pgpMessageView.test.ts` and
   `src/__tests__/smimeVerdict.test.ts` compare the existing UI to the
   shared addresses and revocation cases. Link the same examples to
   `tests/e2e-real/pgp.spec.ts` and `tests/e2e-real/smime.spec.ts`.
   Run both Vitest suites and the real desktop and PWA journeys.
2. In `MailTest.kt` require one explicit From mailbox. Include missing
   and multiple authors and an unrelated Sender. Verify that parsing
   ordinary mail still works. In `Mail.kt` and `SignatureDisplay.kt`
   provide a conservative author address for the two readers.
3. Exercise matching, unknown and mismatched addresses, including display
   names and several user IDs, in `PgpTest.kt`. Use the valid user IDs
   returned by PGPainless after verification in `PgpText.kt`. Keep the
   fingerprint visible. In `PgpControls.kt` and `Screens.kt`, pass the
   parsed address and identify the signed text in its own dialog.
   Keep the same mailbox checks when selecting keys in `PgpKeys.kt`.
4. In `SmimeTest.kt` check a verified issuer and explicit unknown
   revocation status. In `Smime.kt` and `SmimeControls.kt` keep the
   checked text and issuer together and clear earlier results on retry,
   cancellation or mail changes. Run all three focused JVM suites.
5. Drive the actual activity in `SignerDeviceTest.kt` and
   `tests/e2e-real/android-signers.device.ts`. Seed synthetic local
   messages with existing fixtures. Use a disposable public certificate
   on the device. Verify labels and mailbox state. Register with
   `tests/e2e-real/android-device.ts` and `playwright.android.config.ts`.
   Run on both folder layouts without external calls.
6. Extend the checks in `scripts/android-parity-run.test.js` before
   mapping only covered cases in `docs/android-parity.json`. Update
   `android/README.md`. Run the full release, native, transport, browser,
   desktop and catalogue checks on the combined tree.

7. Include both real Linux signature specs in the TypeScript and ESLint
   checks. Keep the optional passphrase and signing parameters explicit
   in `server/fixtures/pgpMail.js`. This also checks the existing cases
   for unsigned mail and keys without a passphrase.
