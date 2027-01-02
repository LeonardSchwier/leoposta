# Android address book and system documents

Follow the [Linux feature inventory](../features.md), the [Android design](android.md), [DAV file rules](android-dav-files.md) and [contact fields](android-contact-fields.md). Keep the selected CardDAV address book and CalDAV calendar as the only destinations. Continue to accept standard files from the system chooser, including exports from apps that use DAVx⁵. This work does not access another application's account data, install certificates, synchronise device address books or add permissions.

## File selection and authentication

Complete a real round trip with Android's own document provider. Use the production activity and the system confirmation screen. A VCF or ICS selection must stay bound to the previously chosen account, DAV user, collection, operation and activity result ticket. Keep the pending selection in the activity view model only. Losing focus to Android's picker may lock the app. A new system confirmation is then required before the provider stream is opened, a preview is loaded or the export is written. A cancelled confirmation must leave the app locked with no import, no export data and no automatic new confirmation. Account and collection changes invalidate pending work. The user must confirm the count and destination of each import. Re-read the current server state when exporting, including changes made while the picker was open.

Keep the existing cancellation, rotation and duplicate checks. Test positive transfers in addition with temporary named documents and explicit activity credentials on the isolated API 29 emulator. The test may touch only its own freshly created documents. Never pick or overwrite a pre-existing document. Exercise real application trust settings in production. Use a short-lived test-only TLS context on loopback in instrumentation. Do not retain picker grants.

The API 29 file picker processes gestures on its list. Its accessibility tree can show a title and an enabled item with no click action. The test may tap only the verified visible title of the uniquely named fixture in the expected system window. It must recheck the package, item, title and location before input and restore accessibility service flags afterwards. No device-specific screen coordinates are stored.

## Messages involving a contact

The [Linux search](../../server/lib/contactMail.js) uses up to ten contact addresses in one account. Let a user explicitly search from a contact card. Fetch selectable folders in that account only, excluding Junk and Trash. Also ignore recognised spam and trash names when the provider omits the special-use tags. Search From, To, Cc and Bcc as Linux does, then check exact addresses without regard to case. A provider substring result must never become a match on its own. Use read-only mailbox access and envelope fields. Search old mail as well as messages in the current inbox window. Do not download message bodies until the user selects a result. Rank virtual folders last to avoid repeating the same message ID from All, Flagged or Important. Keep identical numeric UIDs in different physical folders separate. Use the selected row's own folder and the packed UIDVALIDITY plus UID when opening a result.

List the newest 100 matches by date with the folder, sender and subject. Show the total and identify partial results if an individual folder could not be searched. Explain any limit or failure. Bound memory, interrupt between folders or batches and ignore late results when the dialog is closed or the app is locked. The search must never open a message or mark it read automatically. Route a selected message through the ordinary reader. An existing editor, send or move takes priority.

Use the IMAP provider's server-only search command and message cache mapping.
Request at most 500 positions at a time and fetch envelopes for at most 100 at
once. Release cached message headers at the end of each batch. A refused
command, a renumbering during the search or more than 50,000 server candidates
makes that folder incomplete. Keep a Message-ID set only when virtual folders are present. Limit
it to 50,000 IDs, 8,192 characters per ID and 2 Mi characters in total. Beyond
the limit, include physical matches and report the virtual folders that cannot
be compared. When opening a message from another folder, reload its normal
list on return. Discard that request on account change.

## Add a correspondent

Offer the sender and actual recipients of the currently displayed message, including names with non-ASCII text, quoted commas and a syntactically valid group. Do not substitute Reply-To, a return path or an address from the previous message. Bcc is excluded from these suggestions. Use one entry per address and show exactly which address is selected. Keep the address of the signed-in user available when it is the only recipient, consistent with the desktop contact picker. Require an explicit selection. Preserve the editable name and any additional fields in the [same contact editor](android-contact-fields.md). If an address already exists in the selected book, tell the user and require an explicit choice to add another copy. Never replace an existing UID while adding a person. Allow creation after configuring a missing address book. Closing the address book must return to the same letter without sending mail or changing other flags.

## Evidence and scope

Check live results with Dovecot, SMTP and Radicale using the production Android launcher, plus independent mailbox and CardDAV reads. Use the existing [Linux contact search](../../tests/e2e-real/contact-mail.spec.ts) and [add from message](../../tests/e2e-real/contact-from-message.spec.ts) tests. Include explicit Junk and Trash fixtures, a substring decoy, a recipient-only hit, a private sent copy and more than a page of unrelated messages. The emulator must show the exact folder when a contact result opens. Keep individual tests for failure, cancellation, limits, merged copies, multiple people and stale arrival.

This change covers the selected address book only. Multiple writable books, offline contact edits and Android system sync remain separate work. Every partial catalogue claim must describe its limits.
