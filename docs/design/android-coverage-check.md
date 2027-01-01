# Keep paired Android and Linux coverage visible

A catalogue entry can already have a Linux case and an Android case without any recorded limitation. The development workflow lets known gaps remain while the app grows. A change that adds a limitation to a previously paired entry currently passes the continuity check even with identical test titles. A changed platform equivalent can also carry a review for its earlier description.

## Behaviour

Compare the exact base and proposed catalogues in [the continuity check](../../scripts/android-parity-continuity.js). A pair means a Linux case and either an Android JVM case or an Android device journey. If a pair without a partial marker gains one, report the feature ID and fail the comparison. A developer correcting an earlier overstatement can supply a fresh `coverageReview` reference alongside the new limitation. A reference left over from the base does not qualify. Its purpose is independent of the `review` for a platform equivalent. The release report must still count that feature as partial.

When a platform equivalent changes, require a review for the revised description. Trimming surrounding whitespace must not turn a previous reference into a new one. Pending reviews for unchanged descriptions can remain pending. A reference is a pointer for reviewers. The script does not contact a service or infer approval from the contents of an external page.

## Limits

Keep incremental mapping of old gaps and renamed tests working. Do not waive any checks for new IDs, missing runners or lost device cases. Test the comparison with named host and device cases and a disposable Git repository. The command should fail even in development mode. Existing reviews still need to decide whether the scenarios describe the same user outcome and whether a link really supports the change.
