# Android new-mail notifications

## What the user sees

Use the [new mail design](new-mail-notification.md) for the monitored accounts, folder choices, first observation and the effect of clicking. Android keeps a visible monitoring service with direct IMAP IDLE and a periodic job. No push token, Google service, relay or credential handoff is needed.

Enabling the service requires notification permission and an available mail channel. When blocked, keep monitoring off. Explain how to enable it through the system settings. Revoking permission stops monitoring and clears outstanding mail notifications when detected. On Android 13 and later, keep the existing request for notification permission.

A folder with new unread mail gets a private **Neue E-Mail** notification. Another delivery in the same folder updates it, while other folders retain independent actions. The visible notification contains no sender, account, subject, folder or body. Keep secret lock screen visibility. These are deliberate privacy choices for Android. The Linux app can include sender and subject.

A tap brings the user to the corresponding account and folder after a successful unlock. It never opens a message or marks it read. Cancelling leaves the mailbox locked. The regular launcher, the persistent service notification and unrelated intents do not request a folder. An invalid or expired target cannot select a folder. Preserve a visible editor, outgoing delivery and any restored draft. If navigating would interrupt work, keep the current screen and provide a short notice inside the unlocked app.

## Routing

Use an [explicit immutable one-shot PendingIntent](https://developer.android.com/reference/android/app/PendingIntent) for MainActivity. Use an opaque random [Intent identifier](https://developer.android.com/reference/android/content/Intent#setIdentifier(java.lang.String)) so each published action has a distinct identity. Never trust a mailbox, message, folder or user-supplied extras in an intent. Only the matching pending action in the app's private store can select a target. Use independent random identifiers for system notification tags and action tickets. The key in the private store is the existing per-folder monitoring key. Folder names stay in the encrypted folder selection. Persist no message text or grant to unlock the app.

On a warm start handle [onNewIntent](https://developer.android.com/reference/android/app/Activity#onNewIntent(android.content.Intent)). On a cold start record the pending action without opening the vault. On recreation do not read a consumed launch action again. Allow the pending ticket to survive a system authentication window. Cancel it on explicit refusal. Resolve after successful authentication and on a background dispatcher, using the current accounts and their selected folders. A paused account, a disabled monitor, a removed folder or an ambiguous or replaced ticket cannot route. Serialize publication and consumption with monitoring changes. Clear invalidated actions and alerts on deselection, account removal, disable and a changed UIDVALIDITY. On a storage failure, do not advance the unread cursor as if an alert had been published.

## Evidence

Use isolated Android 10 device tests against real Dovecot with slash and dot layouts. Choose a non-INBOX folder of a second account, leave the first account visible and turn on monitoring. Deliver to a selected and an unselected folder only after the activity stops and IDLE is acknowledged. Check the original IDLE connection receives EXISTS. Exercise the pending action, require the system PIN, inspect the displayed account and folder and verify that the server messages are still unread. Test replacement, removal, cancellation, disabled notification access and drafts separately. Keep the existing launcher, storage, combined inbox, recovery, delivery and DAV checks.

Run the Work folder journey a second time with a dropped connection.
Wait for both the stopped activity and the first acknowledged IDLE.
Close that stream at the local TLS proxy and record the TCP connections
already accepted. A handshake that finishes late cannot count as a
reconnection. Wait for IDLE on a newly accepted connection before posting
the two messages. The Work folder must report two messages in that IDLE.
Any other acknowledged IDLE still active at delivery makes the result
ambiguous, even if its TCP connection predates the interruption.

The device reports the private notification after checking its channel,
title, visibility and background state. The replacement transport must
survive until this report. A normal DONE and another IDLE on the same
connection are allowed. A new monitor connection before that report
invalidates the proof. Then open the alert and check the folder and
unread flags as in the uninterrupted journey.

The device exercises a controlled emulator. Long power-saving cycles, real devices, other vendor permission settings and the delivery timing of periodic jobs require separate checks.
