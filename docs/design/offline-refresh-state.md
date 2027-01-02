# Keeping offline mail available through a failed refresh

A first page can come from the offline store. It has a total, a paging
position and a notice about the source of the messages. A later refresh
can fail before any replacement rows arrive. The visible list must keep
its existing notice and access to older rows until a successful response
replaces that list. Show the problem and allow the user to keep reading.

Treat an online event as a reason to check again. Wait for a successful
live response before leaving offline mode and requesting the normal
offline synchronization. A second failed request must leave the list
ready for the next reconnection. Keep results and errors scoped to the
current account and folder, including when a request finishes late.

Check the behavior with a saved inbox larger than one page. After a
truncated response, verify the error, the notice and the original rows,
then request the next page. Check the original IMAP identities and read
flags after the server resumes.

Apply the notice to the rows on screen. A second page can be supplied
from disk after a live first page, and a new search can be answered from
disk independently of the inbox. Mark the list offline in both cases.
Recheck a visible search on reconnection. A change of account must
discard the previous account's pending synchronization. Paging always
uses the order and folder of the list that produced the displayed rows.

After a change from the local copy to live mail, fetch older rows from
the server again. A new live page and a previous offline page can use
different ordering. Even on the same source, an older page can include
messages removed elsewhere. Discard that page if keeping it would
exceed the current total, and leave the paging control available.

For a live newest-first refresh, compare the number of new UIDs above
the previous maximum with the increase in the mailbox size. If there is
an unexplained difference, or no overlap, do not carry the old tail
forward. The oldest-first view cannot see new high UIDs in its first
page. Recheck previously loaded live rows in that order. Keep the
existing handling of stored date ordering for offline-only pages.

Treat a changed total during paging as a change of position in the
folder. When the source changes, the same count can still describe a
different set of messages. In either case load the requested range
again, using requests of at most 200 rows each. Publish the result
only after all its parts have arrived. Keep the existing page if
the account, context, sort order or action changed in the meantime.

The pending-action registry distinguishes a pending move from a pending
flag change. Omit a moving row. Apply a flag change to the matching
message even when returning to the same folder after a round trip.
Keep IDs of selected rows still displayed. A confirmed removal in a
complete live folder can still show the missing-message notice, while
a discarded later page no longer leaves an actionable selection.
