# Linux and Android continuity implementation plan

Follow the [continuity rule](../design/android-parity-continuity.md). Start with an isolated worktree and record the clean frontend, lint and inventory baseline. Keep bootstrapping support for already published gaps. Avoid changing the release decision or the checks for real devices.

## Catalogue comparison

1. In `scripts/android-parity-continuity.test.js`, import `compareCatalogues(previous, current)` and `compareWithBase(sha, root)` from `scripts/android-parity-continuity.js`. Pass catalogue objects with a `features` array. Use the actual stable ID syntax, nullable explicit `linux` and `android` and optional `androidDevice`. Check the unchanged catalogue, existing partial mappings, missing and malformed fields, duplicate and removed IDs, lost host or device evidence, a new one-sided ID, new two-sided host and device cases and platform equivalent review references. Observe failure with `node --test scripts/android-parity-continuity.test.js`.
2. Implement the comparison as a pure function. Return errors in stable order or throw on invalid input. Require new IDs to carry test references for both platforms. Keep previous host and device coverage separate. Allow replacing cases, improving existing mappings and unchanged old gaps. Reject removing a reviewed exception's review or introducing an unreviewed platform substitute.
3. In a temporary fixture repository created in the Node test, compare the catalogue in the worktree with an exact committed base. Test an unknown, missing, zero, truncated or malformed revision and malformed or missing source data. Use `execFileSync('git', ['show', sha + ':docs/android-parity.json'], { cwd: root })` with a validated full SHA. Read data only. Keep the script small and its messages actionable. Repeat the test, then run the comparison on the current checkout and its real parent.
4. In `.github/workflows/android.yml` fetch the base revision. Invoke the comparison before expensive jobs for a pull request, merge queue or main push. Select the corresponding base SHA from the GitHub event. Keep the existing same-revision execution of named test cases, objecting to skipped and failed tests even when the remaining gaps are informational on porting branches. Run all parity tests.
5. Explain the new feature rule and a local reproduction command in `android/README.md`. Link from `docs/design/android.md`. Preserve the full device and release gate.

## Mail evidence

1. Audit unused existing device, JVM and provider tests against the exact Linux cases in `tests/e2e-real/`. For a candidate, identify the individual assertion in both tests. Mark limited Android coverage explicitly. Never infer UI evidence from a JVM test.
2. Add targeted matching assertions to `scripts/android-parity-run.test.js`, then update the corresponding entries in `docs/android-parity.json`. Use a stable platform-specific case ID that the normal runners already execute.
3. Use sender, recipient and message identity assertions against Dovecot and the SMTP sink for new delivery tests. Use only a disposable account, a fresh Android 10 emulator with a fixture PIN and a test-only trust context. Confirm normal and interrupted submissions independently of the app.
4. Repeat all provider and emulator cases in both IMAP layouts. Verify clean Git revision matching for the device report, desktop cases and host tests. Run the pre-push checks in `skills/verification.md` and obtain independent review. Keep the Android roadmap entry open.
