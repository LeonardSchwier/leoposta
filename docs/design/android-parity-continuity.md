# Keeping Android and Linux behaviour aligned

A change to the [feature inventory](../features.md) already requires a new inventory checksum. The current [catalogue](../android-parity.json) links some stable feature IDs to named Linux and Android cases. During porting, the report lists gaps. A developer can remove a test reference and leave a new gap without executing the removed test. Android and Linux should keep the coverage already earned, and new capabilities should arrive with tests on both platforms.

## Compatibility rule

On pull requests, merge groups and pushes to main, compare the proposed catalogue with the catalogue at the exact base SHA from the event. Read JSON as data from Git. Never run old source code to make this comparison. Reject a missing or malformed base, duplicate IDs, deleted stable IDs, empty titles and loss of an existing test reference. A renamed or replaced test must pass through the normal test runners. A device case cannot silently be replaced by a host case. Keep host and device references distinct. Additional tests may improve coverage for an old ID in stages.

For a new ID, require a Linux journey and an Android host or device test. Reject a partial claim on a new feature. Explicit platform equivalents need a review reference. Keep partial coverage visible for existing IDs. The tests must pass even when remaining gaps are informational on development branches. A complete distribution still requires the separate release checks in the [Android design](android.md).

## Scope

Read the feature inventory during review. A checksum cannot identify a new behaviour omitted from the catalogue. Reviewers check that each new user-facing capability has a stable ID, real outcomes and matching tests. Ordinary prose edits may update the checksum without inventing features. The comparison does not imply semantic equivalence, physical device approval or distribution readiness.

## Verification

Run the checker against fixtures for dropped features and references, partial migration, malformed catalogues and newly mapped cases. Demonstrate a comparison on a real Git base. The report still executes named Linux provider tests, the release JVM tests and selected Android device cases from one revision. Verify mapped outcomes against both IMAP layouts, including independent provider assertions where data changes.
