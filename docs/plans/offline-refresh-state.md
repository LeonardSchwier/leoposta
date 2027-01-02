# Verify mail after a failed list refresh

1. Reproduce in `src/__tests__/appStaleList.test.ts` with a partial
   offline page and a rejected background request. Check the error,
   rows, notice and paging control. Simulate reconnection and require a
   single synchronization after the first successful live listing.
2. In `tests/e2e-real/offline-read.spec.ts`, save 52 real messages
   through the normal synchronization endpoint and stop the test IMAP
   server. Truncate one successful offline response before it reaches
   the browser. Confirm the application reports the parse failure and
   the two remaining rows are accessible. Restart IMAP even on failure.
3. In `src/App.svelte`, preserve the displayed list information through
   the failed refresh. Keep stale responses from changing another folder.
   Check another failed reconnect and a folder change in the focused tests.
4. Run both desktop clients on the real stack, the mail list unit tests
   and the full repository checks. Keep the existing API error checks.

5. Check the same behavior when the connection drops between live mail
   and a second page or a search. Observe the response source on each,
   then restore IMAP and verify the search resumes before synchronizing.
6. Check a failed sort, a rejected list after clearing a search and an
   account change. Never apply the old list offset to another query or
   synchronize the wrong account.

7. Load two pages. Change the oldest visible entry on the server while
   the client has a different view. On reconnect, request page two from
   live mail before displaying it as current. On a live refresh that
   makes the retained list exceed the server count, keep the fresh page
   and offer the rest again. Check the original and new IMAP identities
   and flags as well as both clients.

8. Reproduce the same live change with an incomplete second page set.
   Start with 101 messages, load 100, replace message 2 on IMAP, and
   refresh. An equal number of displayed rows cannot establish continuity.
   Keep the earlier regression with 52 messages and the existing case
   where a pure arrival must retain the page just requested.

9. In `src/lib/listSync.ts` compare the UID increment with the change in
   `listTotal`. Verify with `src/__tests__/listSync.test.ts`. For the
   oldest-first order, verify the previously loaded range directly in
   `src/App.svelte`. Exercise deletion and replacement on IMAP with the
   first page unchanged. Retain the old rows and error notice if the
   request fails during the refresh.

10. Exercise an IMAP removal between a second and third page with 102
    rows. After loading 100, a remote deletion changes the meaning of
    offset 100. In the UI test, check every remaining UID by its
    subject and compare IMAP flags before and after the next refresh.
    In component tests also interrupt a multi-batch request and then
    try again. When a new total invalidates the offset, reload through
    the requested page with bounded requests and replace all rows
    together. Reject a result after a local action or scope change.

11. Recheck the range on an offline to live transition or a live to
    offline transition even if both sources report the same number
    of rows. A local copy can differ by one UID at each end. Use
    original IMAP flags and identities to verify that paging changed
    none of the server data. Retain the state of ongoing flag changes
    during the range read, skip pending moves, and remove vanished UIDs
    from the selection. Exercise both component and real server cases.

12. Hold a star request until a round trip through Archive. Returning
    to Inbox has no previous rows to merge. Keep pending flag changes
    separate from pending removals in the existing action tracker. When
    the target row is returned by a page or a refreshed range, apply
    the pending flags to its server values and keep it visible. Ensure
    the same UID in another folder is unaffected. Verify rollback and
    receipt on the original IMAP account.

13. Extend the IMAP replacement test by opening an earlier row
    before a refresh which invalidates the tail. Release the selection
    of rows that are no longer in the displayed range, including the
    removed members of a multi-selection. Preserve the existing
    missing-message notice for a confirmed removal in a complete
    live folder. Disable actions on missing IDs.
