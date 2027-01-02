# Selecting and replacing an offline mail copy

The [mail features](../features.md) and [offline design](offline-sync.md)
define what people should find on the device when a mailbox is unreachable.
The [examples](../contracts/mail-copy.json) drive Linux and Android. A
manual Android download needs an unlocked account and enough free space to
keep the current copy until the next one is complete. An interrupted or
failed update leaves the last completed copy usable.

## Scope

Offer all messages, the last twelve months or the last three months. Start
a new Android copy with three months and Inbox selected to limit storage
until the user chooses more. The Linux default remains all mail. Compare
folders by their full IMAP path and keep Inbox in every selection, ignoring
case only for Inbox. Use the same calendar day in UTC three or twelve
months ago, or the final day of the target month if it has fewer days.
Include the entire boundary day. The server applies [IMAP SINCE](https://www.rfc-editor.org/rfc/rfc9051.html#section-6.4.4) to the
internal delivery date. The date written by the sender can be different.

Read the selected folders without changing any messages. Bound IMAP
selection to the latest 5,000 positions per folder. A truncated folder has
a visible warning. Check sequence stability and UIDVALIDITY during each
transfer. Use the standard server search path with no local full-body
fallback. Do not fetch a body known to exceed the Android message limit of
2 MiB. Keep a list entry and explain why it needs the server. A loss of the
connection, an inconsistent response or a local write failure cancels the
replacement.

## Local data

Use a fresh random directory per transfer in app-private storage excluded
from backup. Encrypt both the selected folders and message data with the
account key from Android Keystore and AES-GCM. Bind each record to the
mailbox, generation, type, folder and message identity. Limit record sizes
before reading and after encoding. Avoid sender names, folder names,
subjects and addresses in paths, status logs and diagnostic output.

Publish the encrypted index only after all selected folders are stored.
Recheck the device grant, account key and previous index before committing.
A single writer builds a copy for a mailbox at a time. An abandoned folder
can be removed on the next transfer. Preserve a damaged index for explicit
review. Replacing a copy retires the previous generation and legacy cached
mail for that account. Deleting a copy requires a separate confirmation,
does not change IMAP, and leaves pending read and star changes, drafts,
planned submissions and DAV data intact. Removing the account must also
remove its mail copy.

## Interaction

Show the account, selected interval and folders, then ask for confirmation
before replacing a complete copy. Keep the saved selection when reopening
the page. Report work in progress, messages and actual encrypted storage by
folder, any messages with only a list entry, and any limits reached.
Support pausing and resuming a running download, stopping it and starting
a fresh copy. Leaving this page, locking the device or changing the active
account cancels the current transfer. Background automatic downloads are
outside this increment.

Use the saved selection in the existing mailbox, folder list and reader
on a network failure. A saved body contains the original MIME source,
headers and attachments. A cached message has no live invitation actions.
Never use a cache to mask a certificate failure, an authentication error
or a stale UID. Read and star changes use the separate protected queue.
Do not infer that a missing body was opened or mark it read. In the
Linux reader, apply the returned flags after a successful response.
A failed body request leaves both the row and its unread count intact.

On Android, clear the former list, reader data and search when entering
the transfer screen. Keep the candidate folder names in that unlocked
screen only. Rebuild the mailbox view on return, including after Home
or a lock. A cancelled writer can still be finishing a network request.
Keep the last saved selection visible and wait for that writer to stop
before allowing a new transfer. Reload the latest index after it stops.

## Checks

Compare selected counts against IMAP throughout a shrink, exclusion and
expansion. Include the last day of a month, leap years, non-UTC phones and
messages whose sent dates are misleading. Drive the real Android activity
with an isolated TLS fixture. Exercise lock, cancellation, failure, missing
bodies, local removal and reopening. Verify the account and every server
folder independently. On Linux, cover both the browser and the desktop.

## Linux reader ordering

Opening a message can overlap with a deliberate change. Keep an
acknowledged or pending star when an older body arrives. If the star
request fails, undo only that flag. While a row is opening, the U
shortcut asks to leave it unread after opening. A missing body therefore
stays unread without a needless write. Apply a queued read choice only in
the original view. Scope pending actions by mailbox and folder, using
account-qualified row IDs for the combined inbox. Leaving and returning
to a folder invalidates the old reader response.

## Reading and starring saved mail

The downloaded message list is a snapshot. While online, read the
server flags for the exact folder and packed UIDVALIDITY plus UID.
Keep pending user choices ahead of these observations. Once a choice
is confirmed, the current server flag can still differ from the
snapshot. Keep that difference with the encrypted flags so that
another outage shows the last observed state.

Read the generation and downloaded rows together. An acknowledgement
belongs to that generation alone. On a replacement or removal, ignore
previous acknowledgements and retain the separate pending changes.
Old four-field records can still supply acknowledgements for the
automatic cache. Discard a delayed observation if the active generation
has changed. A partial fetch leaves other folders and unobserved UIDs
alone. A new UIDVALIDITY retires changes for incompatible identities
when the new validity is known. The original downloaded content may
still be visible until the user replaces or removes the copy.

Retain at most 10,000 individual confirmed flag values per account,
with a separate limit for pending edits. An older evicted observation
falls back to the original snapshot when offline. This data does not
rewrite MIME content or turn a missing body into a read message.

## Copies that span UTC midnight

The shared examples have fixed delivery days once appended. A copy
uses the UTC date of its own start. These dates can differ even during
one visit to the settings page. Keep all five messages and all five
window changes in the real tests. Compare each saved Android index to
the exact set for its recorded start day. The host can prepare the
results for the preceding, current and following UTC day without
changing the device clock or consulting the app's message counts.
The desktop test uses a single-day setup because its status response
has no copy start timestamp.
