# Safe DAV editor refresh

A desktop and PWA journey moves an event from Home to Work while DAV is offline, renames it, then replays the two queued operations. Occasionally the UI accepts the rename for the old Home address. The trace shows the destination PUT and source DELETE followed by another PUT to the source. The dialog closes before Calendar.svelte has replaced the old view. Reopening captures its old address and selection. Saving becomes possible once loading ends. A late click must never recreate that source.

## User contract

* Once a save or removal is accepted, retire the old clickable resource immediately, including its recurrence instances and context actions. While the write is undecided, protect the active editor and the affected actions. A failed write must retain editable input. On a failed refresh, report the error and keep stale data out of subsequent editors. Retain the ability to retry by refreshing.
* This applies to related task and contact editors when the same race is demonstrated. Preserve explicit cancellation when idle. Do not lose edits to another resource due to an old callback.
* A stale calendar update naming a source already queued for deletion must receive the normal 409 conflict. Check the cached copy before sending if the connection just came back. Retain retrying a refused move, explicit creation, and changing the queued destination. A queued delete is not proof that the server has already applied it. Suppress stale live rows while their removal is waiting and display the queued version of a move destination. Keep unrelated live changes visible. A second move must start from the displayed destination, preserving the original write dependencies.
* Keep all current credential, sync, and request boundaries. Never expose a real account or DAV object in diagnostics. There is no new background operation.

## Chained moves

A second move made from a visible pending destination depends on the first move. A refusal of that first destination leaves the original source intact. Keep the final edited revision recoverable, prevent its upload to a second destination while the prerequisite has failed, and avoid restoring a temporary resource the server never created. Preserve the dependency across edits, retry and restart. A verified successful chain must still leave exactly one remote event.

## Recording the move

A queued move initiated by the calendar editor must persist its destination and conditional source removal together. Include the old collection and available ETag with the explicit move request. A successful response for both queued operations is final for the client. A crash or lost response after the first request must not leave the second request up to the browser. Reject a mismatched source or destination before changing either copy. A request using the older format retains its separate delete, as does a successful direct write to the live server. Never infer a new deletion from an incomplete historic queue.

## Verification

Hold the real list response after a move, exercise immediate reopening, and assert the linked put/delete pair, unique destination, and empty source against Radicale. Simulate failed refresh, delayed writes and adversarial timing at the component level. Verify the queue before and after a refused stale save. Use the existing offline stack only in its isolated test run. Repeat with both IMAP layouts in PWA and desktop, including WebKitGTK smoke.
