# An editor that outlives its offline draft

A person moves an appointment from one calendar to another while offline.
The new resource has no remote ETag yet. Its editor knows the exact local
draft. A background sync can deliver it after that editor opens and before
the next save. The draft disappears from the queue. An unchanged appointment
can then cause an unexpected conflict when it is moved again.

Let an existing editor finish an edit, move or deletion only if the
server confirmed that exact local creation and it is still current.
A normal online copy or a weak or missing validator grants no new rights.
Keep the existing protections against replacing someone else's change.
When in doubt retain the editor's inputs and ask the person to reopen.
Never print an address, calendar file or validator in diagnostics.

## Proof of delivery

Add a flag on the existing local object. Only a successful conditional
creation of a calendar draft with a strong response ETag can set it.
A regular fetch, offline change, copy or subsequent write clears it.
Existing databases start with this flag off, including unsent operations.
Use the existing stored data and draft revision. Do not copy calendar
contents or create a history of past revisions.

A request without a provider version may refer to this delivery only for
an exact calendar, resource, UID and draft revision. Require an explicit
empty version as sent by the editor and no outstanding or failed local
operations for that resource. Confirm the strong ETag with a conditional
GET of the saved source and check the response. After the asynchronous
read check the account and lock again and repeat the local checks. Use
the established conditional queue path for the requested change. A move
still records both operations in one transaction. Reject a stale,
unverifiable or ambiguous request. Keep conditional PUT and DELETE at
delivery time to cover a further change during synchronization.

## Test evidence

Cover both sides of the race in the PWA and desktop. Keep the existing
pending move case. For a second case, deliver the first move while its
editor is open and verify the actual contents on Radicale before saving
again. Then check the unique destination, unrelated records and empty
queue after sync. Test rejected versions without suppressing API errors.
For the separate repeat editor test require the current write response
and dialog dismissal before looking for a repeated success toast.

For a refused destination the pending count can change between the
browser's save response and the next status read. The test gateway
holds the actual write until both the original count and the in-flight
count have been checked. Reads and the real background timer stay live.
Verify the refusal and the final provider contents after release.
