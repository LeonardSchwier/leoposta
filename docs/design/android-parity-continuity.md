# Keeping Android and Linux behaviour aligned

A change to the [feature inventory](../features.md) already requires a new inventory checksum. The current [catalogue](../android-parity.json) links some stable feature IDs to named Linux and Android cases. During porting, the report lists gaps. A developer can remove a test reference and leave a new gap without executing the removed test. Android and Linux should keep the coverage already earned, and new capabilities should arrive with tests on both platforms.

## Compatibility rule

On pull requests, merge groups and pushes to main, compare the proposed catalogue with the catalogue at the exact base SHA from the event. Read JSON as data from Git. Never run old source code to make this comparison. Reject a missing or malformed base, duplicate IDs, deleted stable IDs, empty titles and loss of an existing test reference. A renamed or replaced test must pass through the normal test runners. A device case cannot silently be replaced by a host case. Keep host and device references distinct. Additional tests may improve coverage for an old ID in stages.

For a new ID, require a Linux journey and an Android host or device test. Reject a partial claim on a new feature. Explicit platform equivalents need a review reference. Keep partial coverage visible for existing IDs. The tests must pass even when remaining gaps are informational on development branches. A complete distribution still requires the separate release checks in the [Android design](android.md).

## Scope

Read the feature inventory during review. A checksum cannot identify a new behaviour omitted from the catalogue. Reviewers check that each new user-facing capability has a stable ID, real outcomes and matching tests. Ordinary prose edits may update the checksum without inventing features. The comparison does not imply semantic equivalence, physical device approval or distribution readiness.

## Verification

Run the checker against fixtures for dropped features and references, partial migration, malformed catalogues and newly mapped cases. Demonstrate a comparison on a real Git base. The report still executes named Linux provider tests, the release JVM tests and selected Android device cases from one revision. Verify mapped outcomes against both IMAP layouts, including independent provider assertions where data changes.

Use the [clean Android release build](../../android/README.md) for a reproducibility check. Two local builds from the same application inputs differed in one DEX file and its baseline profile after incremental Kotlin compilation. A fresh compilation in the two worktrees produced identical class files and APKs. Keep normal incremental builds available for local editing. Recheck the unsigned artifact and use the exact same binary for the separately signed installation copy.

## SMTP confirmation and restart

The [launcher check](android-device-credential.md) exercises the real device lock. Extend that evidence with a separate delivery test using the same launch path on Android 10. Run only on a named disposable emulator with a fixture PIN and empty vault. Open the production activity with one synthetic mailbox, with loopback IMAP and SMTP behind a certificate trusted only in the instrumentation process. A separate process checks the mailbox and SMTP log. No changes to application trust, release signing or credentials are required.

Send a message to To, Cc and Bcc from the Compose editor. Match the envelope, recipients, message identity, Unicode body and saved copy. Check that recipients do not receive a Bcc header. Submit a second message to the local sink's lost-answer fixture. The sink delivers it, then closes the connection before acknowledging it. Require a warning, a retained draft and a disabled send action. Independently confirm one delivery before finalizing anything.

Stop the app process, run the launcher from a second instrumentation invocation, and require device authentication again. The same draft must still be blocked. Only choose **Als gesendet abschließen** after the independent check. Require the draft to disappear and check that the server still has exactly the original two submissions and one Sent copy. Test cleanup can remove only the run's exact fixture account. The Linux explicit retry action and identical message ID on retry remain outside this demonstration.

Check the app outbox and Android's pending delivery jobs after submission, after restart and after completing the draft. A delayed duplicate fails the check even before the server sees it. Retain the account until the second server check completes. A Playwright fixture has a separate time budget for removing its account and any queued fixture deliveries, including on failure or timeout.

## Device storage evidence

The Linux DAV fixture must confirm the complete offline data for its scenario before disconnecting Radicale. A previous sync can report all calendar names while a new event still needs to be copied. First synchronize the empty calendars for a move test. Then create the source event and wait for the exact number of copied events as well as collections. Keep the existing UI and server checks after the outage.

The host test for offline MIME previously parsed a simple HTML message. Add a multipart attachment and verify the actual offline cache on the emulator. Store one isolated message, open it from a new cache instance during a simulated network outage, and compare the headers, body and attachment bytes. Confirm separation across folders, mailbox generations and account removal. Keep authentication and TLS failures visible. Check the same outcomes through the Linux message viewer and the downloaded attachment while Dovecot is stopped.

Run the standalone instrumentation classes on the same named emulator before the recovery test. Parse AndroidJUnitRunner's individual start and finish results. Every required method must start and finish once, and the runner must report success for its full count. Reject skips, failures, duplicate results and missing methods. These tests cover local state, queue ownership, drafts, offline data and setup. They complement the live mail and DAV cases. Keep any behaviour outside these assertions explicitly partial in the catalogue.

## Visible actions and disconnected operations

A function can be present without a test pair. For the reader and editor,
require a visible result on both platforms. Image preview must decode a
local attachment and close. A cancelled paste must leave the previous text
intact. Choosing Markdown formatting must change the formatted body.
For rules, observe the actual entry point and the server outcome in the
existing rule journeys. Compare light and dark mode in the running UI.
For a certificate, cover a rejected archive password and a valid import
for the matching address.

A conversation starts collapsed on Android. A live lookup can fail even
though the current message is readable. Distinguish replies already in
memory from a complete search across folders. An unavailable server
must leave a snooze unconfirmed. Verify the local record as well as the
message on the server. Keep intentional connection interruptions confined
to the test stack and an emulator loopback socket. Never read or replace
the device clipboard outside an isolated test fixture.

Keep differences such as a persistent preference versus an action on one
message explicit in the catalogue. Continue to require every named
instrumentation result. A host test for content and a device test for
its control may belong to the same entry.

## Count feature IDs separately from test failures

The continuity check compares the catalogue from the exact base with the
working copy. On success, show a table for both revisions in the terminal
and the Android job summary. Use the same validated inputs as the check.
Only labels and counts belong in the table. Test names, review references
and user-provided strings stay out of it.

An ID with no Linux test or no Android test belongs to the missing group.
Either an Android host test or a device journey supplies the Android
mapping. Within paired IDs, count partial scenarios first, then outstanding
equivalence reviews, then entries with neither issue. A feature with two
missing tests, or with a partial scenario and an outstanding review, counts
once toward the number of IDs with an open issue. Shared tests may cover
several different IDs. These are counts of mappings. Execution results,
release checks and individual diagnostics continue to run independently.
