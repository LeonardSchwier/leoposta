# Account health

Preferences > Account Health answers one question: what does not work, and how to repair it.

## What it shows, per account

| Finding | Source | Repair |
|---|---|---|
| The stored password cannot be read | `passwordLocked` of the account | Account Settings |
| Mail sign-in does not work | `POST /api/accounts/:email/check` (IMAP) | Account Settings, Check Again |
| Sending does not work | the same check (SMTP) | Account Settings, Check Again |
| Mail is not being copied, or some folders are not | offline status | Sync Now |
| Copying is paused | offline status | Resume |
| Not enough disk space | offline status | Sync Now |
| Calendars and contacts do not sync | offline status | Sync Now, Account Settings |
| Changes could not be sent | offline status | Show Changes, Dismiss |

The check signs in to IMAP and SMTP with the stored account and sends nothing. It runs when the page opens
and on Check Again, limited to 20 per minute. There is no background check: repeated failing sign-ins can
get an account locked by the provider.
