# Choosing recipients from contacts

## Goal

A person composing a message can find more than one address for a contact by typing a name or part of an address. Choosing a suggestion must preserve earlier recipients. An address the person has typed in full must survive focus changes and Enter. Choosing a suggestion does not send mail or edit a contact.

## Scope of the address book

Use the collections already available for composing mail. Linux loads connected address books. Android uses only the active CardDAV book of the current account. A second book in the same home does not grant Android permission to load its contacts. A book switch takes effect when opening the editor again. This remains partial parity. The existing controls for choosing the active collection stay in place.

On Android use the existing DAV client and the app's TLS policy. Project the live response into names and validated email addresses off the main thread. The text being typed stays on the device. Keep a single result per case-insensitive mailbox in the result list. Do not copy contact photos, credentials or card text into suggestions or persistent caches. End the editor's lookup on disposal. A change of account starts with an empty list. A missing book or unavailable server must leave ordinary manual entry usable.

## Editing the draft

Match a case-insensitive word prefix in the formatted name, or a substring of the mailbox. Show at most eight addresses after excluding earlier recipients in that field. Use the actual mailbox alongside the contact's display name. Multiple addresses on the same card remain independently selectable. Preserve the earlier addresses even if a quoted display name contains a comma. Reject incomplete quotation, unsafe text, invalid mailboxes and suggestions that would exceed the recipient limits. Never substitute a different person for a complete mailbox on focus loss or implicit confirmation.

The Android editor presents choices only for the focused final token with the insertion point at its end. A tap selects a visible address. Hardware arrow keys can select a row and Enter can confirm the highlighted row. Escape dismisses the suggestions. Regular editing, the app lock, delayed delivery and sending remain separate operations. Verify the current account, editor, field contents and selection before applying a choice. Drop obsolete input and results on lock, account change or submission.

## Common examples and boundaries

The shared examples in [contact-suggestions.json](../contracts/contact-suggestions.json) cover two addresses for one name, a partial email address, an explicitly typed mailbox inside another address and the ninth candidate after eight matching addresses have already been selected. Linux and Android share the result and recipient expectations. The Android scenario also verifies the active collection boundary, message headers, blind copy handling, actual delivery and the saved Sent copy. Test addresses use the reserved example domain and are scoped by the test run on live mail servers.

Calendar attendees, automatic selection of additional books, device-wide contacts, queued mail and provider credentials are outside this editor change. No account data from another application is read.

## Limits and interruption

All three address fields share the submission limit of 100 distinct mailboxes. If an address is already among those 100 in another field, choosing it does not consume another slot. A stale selection must still be checked against the live set. Disposing the editor or losing the unlocked session cancels the address book request itself. A subsequent editor starts a separate request. Other DAV and mail operations continue independently.
