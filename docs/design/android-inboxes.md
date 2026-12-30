# All inboxes on Android

The [Linux design](unified-inbox.md) gives every message a mail account as well as an IMAP identity. The Android equivalent is a single list accessible from the folder screen when at least two accounts are configured. Selection, open and actions retain that ownership.

## Reading

Show the account address, account colour, sender, subject, unread state, date and star. Use separate text and accessibility labels so that colour is never the only way to distinguish accounts. Sort the loaded rows by date descending with stable tie breaking. Include a manual refresh and a bounded way to request more. Name unavailable accounts and locally cached accounts separately. Retain the other inboxes. Surface the size of the loaded window. Messages outside that window can be reached in the individual account.

Build a new view for each account list. A row is identified by the account's index in that immutable list and the existing UIDVALIDITY plus UID. Reuse an owner only inside that list. Never put an address, credential or message in a saved key. Pass the selected account and message to the normal reader. Check the identity again after fetching that inbox, including when a later page was selected. If it moved or disappeared, show an explanation. The reader keeps the selected account for replies and other actions.

## Actions

The star button acts directly on its row. Long press enters selection. Read, unread, star and unstar also work across accounts. Partition the changes by owner and apply each through the existing offline flag store. Reflect only the confirmed and locally queued changes. Leave unsuccessful rows unchanged and show the totals. A second tap cannot start another write while an action is active. When back navigation cancels a screen, never apply a late response to the next screen. Show neither cross-account search nor folder drag targets.

## Colour

Use the same eight colour names and automatic order as Linux. Show the choice in account settings. The choice lives in its own encrypted setting, bound to the existing account key. Changing it must leave the account, credentials, draft, outbox, other settings and offline content intact. Returning to Automatic removes the explicit setting. Remove the setting when deleting the account.

Import and export the optional Linux version 1 `color` string only from the fixed palette. Invalid values use Automatic. Show an imported choice before saving. Keep the existing server checks, confirmation and refusal to replace accounts. Store a new colour only after adding the account. Report any colour persistence error separately from account creation.

For repeated addresses, keep the first supported entry with its original case, servers and colour. Compare trimmed addresses case-insensitively. Later entries cannot replace individual fields. Use a shared version 1 settings example to enforce this on both platforms. Each platform still validates the file before presenting its own choices.

If saving an imported colour fails after the account has been added, hold a generic warning across stops. Show it only within the unlocked UI. Dismissing it clears the warning. No account data belongs in that warning.

The launcher journey simulates a failed colour write after the activity stops. Check the real activity again after cancellation and recreation of the pending system confirmation. The warning appears once after authentication. Separately, hold the result of an inbox refresh while changing folders. The selected folder must win even if it contains the same UID.

## Verification and limits

Use shared account-colour fixtures in Linux and Kotlin. Exercise real Dovecot with two fictional mailboxes that use the same UID. Check the ordering and account markers on each platform. Star one message and open the other, then verify both messages and flags on the server. Check mixed flag changes on the server and keep a narrow unit case for equal packed identifiers, unavailable accounts and partial writes. Test encrypted colours and draft persistence on Android. A release still needs the remaining Linux workflows, including cross-account filing and undo, and verified performance with large mailboxes.
