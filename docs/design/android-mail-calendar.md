# Mail and the selected event calendar on Android

Follow the existing [invitation](calendar-invitations.md), [appointment](mail-events.md) and [meeting](join-meeting.md) behavior. The [shared examples](../contracts/mail-calendar.json) define the sender, recipient, reply choices, dates, expected time zones, event identifiers and rejected examples. Check the same examples in Linux and Kotlin. Keep the existing standalone mail reader and calendar setup useful without these actions.

## Reading

Read the original message once within the existing message, part and depth limits. A supported calendar part has priority over text and booking suggestions. Treat a calendar object as untrusted input. Limit its decoded size to 256 KiB. Only a single event and a single unambiguous method can drive an action. Show the title, organizer, location and local date and time or exclusive all-day range. Present a meeting destination through the same user-confirmed HTTPS dialog as an ordinary event. Do not fetch a meeting URL to generate the card.

No actionable suggestion on a cached message, in junk, trash or drafts, for a message flagged as junk, after a sender authentication failure, or inside a forwarded attachment. Inspect the flags and folder on the actual IMAP connection. Treat authentication results as a negative signal. Never present their presence as proof of identity. Use the actual mailbox of the open message, including from the combined inbox. Skip bulk plain-text dates, quoted mail, ambiguous numeric dates and invalid time zones. Parse bounded markup as data. Avoid network access, remote contexts and script evaluation. Require a configured event calendar before offering detected appointments.

## Confirmation and delivery

Every mail action previews its effect first and requires an explicit confirmation. State the signed-in address, the actual destination and the time or choice being confirmed. Only the matching primary attendee on a REQUEST can reply. Require one bare mail address for the organizer and a matching message From. If identities disagree or the scheduling object is too complex, keep the message readable and avoid a reply. Do not select Reply-To, an alias, a display name or a linked site as the recipient. Build a fresh iTIP reply for one recipient. Preserve the original UID and sequence and generate a new UTC stamp. Do not copy additional attendees, invitation attachments, alarms, opaque extensions or the original body.

SMTP uses the same account, TLS policy and Sent filing as ordinary mail. Persist an encrypted pending receipt before sending, separate from the compose draft. Bind it to the account, organizer, invitation UID and version. Never automatically repeat a response after a missing acknowledgement, restart, account change or lock. Require explicit review of an uncertain submission. Keep a confirmed reply separate from calendar state so a failed calendar action can be retried without sending a second message. Limit the history and retain unresolved entries until review. Delete it with its account.

## Calendar changes

Use only the account's selected CalDAV collection. Adding a suggested appointment creates a new entry without overwriting an existing UID. Use the Linux identifier based on message ID, start and title. Treat invitations as personal calendar copies. Keep organizer and attendee state out of server scheduling actions, even on a provider that usually sends its own scheduling messages. Show the user whether a reply will also change the calendar. Do not import meeting alarms or attachments. Use a fresh read, direct children, conditional one-shot requests, a strong ETag for a known copy and create-only semantics for an absent one. Never trust a UID alone to authorize replacing or removing a stored event. Preserve unrelated and locally edited resources. A receipt lost after a calendar change requires a refresh.

Work launched by the reader is scoped to the current account, message, folder and unlocked session. Closing the confirmation or locking before approval does nothing. Recheck the grant and selected calendar before starting side effects. Changes already handed to a provider may finish. Never initiate a follow-up when the authorization is gone. Keep warnings visible and never log message content or credentials.

The initial scope is a selected online calendar and individually supported invitations. Recurring scheduling updates, delegated responses, arbitrary custom time zones, system-wide calendar integration and offline RSVP delivery need separate checks. Do not infer full platform parity from the targeted examples.

### Confirmation and clock changes

For a known TZID, reject skipped or ambiguous local times. A matching embedded
VTIMEZONE must agree with the device's time zone rules at each endpoint.
The reader evaluates explicit transition dates and a bounded subset of yearly
weekday rules. Skip unsupported definitions. Reject duplicate scheduling
parameters, including conflicting MIME methods.

The answer preview may also offer a calendar write. Removing a stored entry
requires an independent opt-in. If SMTP fails or the account locks, stop
before any new calendar request. Recheck the grant after connecting to IMAP
and immediately before appending a Sent copy. Distinguish an unconfirmed
submission from a confirmed reply with no Sent copy.

Reserve one meeting at a time across versions. Within the encrypted history,
bind review to a digest of the original version, title, dates, location and
meeting link in addition to the organizer, attendee and UID. A different
revision is still blocked but cannot be used to approve or clear the pending
reply. Retain up to 512 entries and never evict a pending one. If the
original message is gone the in-app review needs access to it again.

### Live message at confirmation

The Android reader only creates an offer from a successful mailbox read. If
reading or marking the message fails and a saved copy is available, parse
only the saved bytes and discard all temporary offers. At confirmation,
reopen the selected folder read-only, check the account and the message's
UIDVALIDITY and UID, then check current folder attributes and message flags.
[IMAP message identifiers](https://www.rfc-editor.org/rfc/rfc9051.html#section-2.3.1.1)
bind that tuple to the original message. A missing message or an unavailable
mailbox stops both operations before the reply is reserved or the calendar
is changed. Open the message again online to continue.

On Linux, attachments, message text and the invitation summary remain
available from a local copy. Calendar actions require a fresh mailbox read.
A connection lost while deciding also makes the open card read-only.
Verify both clients with IMAP disconnected and working SMTP and CalDAV.

### Stored calendar conflicts and delivery status on Linux

Only a verified strong entity tag can authorize changes to an existing
calendar resource. Bind the preview to the account, invitation, calendar,
sender and the existing resource with its contents and revision. If another
client changes the entry, open it again before confirming. Replacing a
different event requires explicit confirmation. A reply already accepted by
SMTP remains sent even if saving its calendar entry fails.

The browser remembers an unresolved reply with an opaque digest, an answer
choice and a random request ID. It stores no meeting text or addresses in
that record. Reuse the same ID when checking the original reply, including
after moving a message that has a stable Message-ID to a different folder.
When Message-ID is absent, bind the attempt to the exact original MIME
bytes using a SHA-256 digest. If the original is unavailable, the fallback
refers to the current folder and mail UID. Check Sent before retrying from
another browser, device or copy.
The server must never interpret reopening a card as permission to resend.
Do not evict an unresolved reply when reaching the 64-record limit.
