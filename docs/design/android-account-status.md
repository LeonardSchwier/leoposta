# Account status on Android

The [account health design](account-health.md) and
[shared cases](../contracts/account-status.json) describe a check that a
user can run without sending a message. The Android screen is under
**Konten und Ordner** and **Kontostatus**. The account setup screen also
has an **Import, Export & Kontostatus** action. Run the check for
one account only on an explicit request. Leaving the screen or locking the
phone clears the displayed results and stops the check before its next
operation. A blocking call already in progress may take until its network
timeout to return. Retrying is a separate choice. Reject an invalid manual account before
saving it. Preserve all explicit server and TLS settings, including
mandatory STARTTLS, and reject a duplicate address without distinction
between upper and lower case.

## What to check

Open the Inbox read-only. Sign in to the outgoing server and close the
connection. Use the same verified TLS or required STARTTLS settings as
the mailbox. List only configured DAV collections using the authenticated
read path for each. A failed operation does not hide the results of
independent services. A permission problem, a rejected sign-in, a
certificate problem and an unreachable service need distinct advice.
Never display an exception, provider response, server URL or credential
in a status message.

Report the number of messages covered by the manual mail copy and the
number of available bodies. Explain any omission or selection limit.
The check reads the current index. It does not open every message.
Report pending read and star changes across folders. For a selected
offline address book, calendar or task list, separate unsent edits,
unconfirmed writes and conflicts. Keep local observations available
when the network fails. Count scheduled deliveries separately from
unconfirmed attempts, active delivery and a missing Sent copy. Missing
or unreadable entries need attention. Check up to 100 scheduled entries
without decoding attachments and state how many remain unchecked. Do not list subjects or recipients,
requeue jobs, replay changes, copy mail, modify a DAV record or repair
an unreadable file as part of the check.

## Evidence and limits

The Linux and Android examples distinguish incoming, outgoing and DAV
failures, then check a successful connection again. Linux offers repair
actions in Preferences. Android offers a repeat check and directs the
user to the screen responsible for each action. Manual copies do not have
a Linux background copying schedule. A clean status check only covers
these operations at the time of the request.

Use independent local clients to compare IMAP flags, SMTP delivery counts
and DAV content before and after each Android journey. Preserve unread
mail, the explicit mail copy, queued edits and unresolved outcomes.
Record a result only when the check belongs to the same unlocked screen
and the account and relevant DAV login are still current.

## Opening status during folder discovery

The folder screen renders before its IMAP listing completes. During the
request the status action stays disabled. Tests must wait for the intended
account on the folder screen, a completed request and restoration, and
current access before searching for the enabled action. The same conditions
apply on return from status. A disabled button or a different account must
never satisfy the check. The status inspection still leaves mail, contacts
and local edits unchanged.
