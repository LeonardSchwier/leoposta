# Mailbox order and paging on Android

The Date control in the Linux inbox changes the end of the mailbox
where reading starts. The Android arrow currently reverses only the
loaded letters. In a long folder that can hide the earliest arrival.

Use a shared set of dated messages, starting above the size of one
native window. In the initial view show the newest arrival. Selecting
oldest first must expose the first arrival in the folder. Further
paging continues toward the other end. Return to the top when changing
direction and give the paging action an accurate label. Read only the
needed header range and keep Compose's lazy list. Keep the existing
server search results together when changing their displayed order.

A provider's sequence numbers select the same end of the mailbox as
the Linux list. Sort the loaded rows by their displayed date. A message
with a backdated header can sort differently from its arrival position.
Neither paging nor ordering marks a message as read. Keep folder
identity, including UIDVALIDITY, in every row. Do not mix the ends of a
partially cached mailbox or replace a retained newest-first copy with
the oldest page. A stored manual copy uses its own complete ordered
headers and the existing per-account encryption.

Commit the direction and page limit only on a successful response.
Preserve the previous rows on refusal or interruption. Account and
folder changes cancel stale operations. Opening a notification or a
different account starts at the latest mail. Inbox rules still observe
new deliveries while reading an older range. The existing offline flag
queue remains scoped to the current account and folder.

The provider checks compare all IMAP identities and persistent flags
before and after the two UI flows. Additional cases exercise empty and
partial folders, changed generations, failed requests and previously
downloaded mail. Keep any limitations visible in the parity catalogue.

A lookahead row is evidence for a button. It does not complete the
next page during an outage. Keep the current window and show a
connection message when the requested page is unavailable. Within a
single encrypted folder record, merge the ends only when the count
and the last UID including UIDVALIDITY still agree. Overlapping rows
use the most recently fetched flags. A gap stays unavailable until
it has been loaded. Treat older list files as newest-first views.

When the user reads from the older end of a long mailbox, retain
the newest page for the default inbox on the next launch. Read its
headers using the same read-only connection. Fetch only positions
outside the requested older range, up to 100 and one lookahead.
The newest identity also advances the rule cursor without a second
login. A changed count during a fetch invalidates the response.
