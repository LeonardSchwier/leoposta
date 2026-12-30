# API reference

The backend serves a JSON API under `/api`. The set of routes is pinned by
[`server/routes.snapshot.json`](../server/routes.snapshot.json); a test
(`scripts/docs.test.js`) fails when a route is missing here.

## Conventions

- **Token.** Every route except `GET /api/health` needs the header
  `x-leoposta-token` or the session cookie. `POST /api/session` with the header
  sets the cookie (`HttpOnly`, `SameSite=Strict`, one year). The cookie counts only
  for requests of the app's own page: `Sec-Fetch-Site: same-origin`, or, where the
  browser does not send that, the header `x-leoposta-client: 1`. `GET /api/idle`
  and `GET /api/new-mail/stream` also take `?token=` because `EventSource` cannot set headers. See [SECURITY.md](../SECURITY.md).
- **Rate limit.** Per client address (the socket address; `x-forwarded-for` is
  ignored), per minute: 20 requests with a missing or wrong token, 3000 with the
  right token. `GET /api/idle`, `GET /api/new-mail/stream` and
  `GET /api/offline/status` are not counted, and
  `GET /api/health` is open. Over the limit the answer is `429` with a
  `Retry-After` header (seconds) and
  `{ "error": "Too many requests. Wait N seconds and try again." }`.
- **Account.** Routes that act on mail, calendar or contacts take the account in the
  header `x-account` (its address; an address with characters outside printable
  ASCII is sent as `u8:` plus the percent-encoded address). Without it the active
  account is used. An unknown or damaged value is `400`, never another account.
- **Errors.** `{ "error": "<readable text>" }` with a matching status code. The UI
  shows the text.
- **Message ids** are IMAP UIDs of the folder named in `?folder=`.

## Status

| Route | What it does |
|-------|--------------|
| `GET /api/health` | `{ ok: true }`, no token needed |
| `GET /api/session` | `{ ok: true }` when the browser is signed in, else `401` |
| `POST /api/session` | Signs the browser in: sets the session cookie |
| `GET /api/status` | Accounts configured, scheduled count, state files set aside |
| `GET /api/version` | Running version and the version installed on disk (update banner) |
| `GET /api/idle` | Server-sent events: new-mail notices for the account |
| `GET /api/new-mail/settings` | Whether to notify about new mail, and the watched folders per account |
| `PUT /api/new-mail/settings` | Saves `{ enabled, folders: { "<email>": ["INBOX"] } }`; no entry means INBOX |
| `POST /api/new-mail/check` | Checks the watched folders now |
| `GET /api/new-mail/stream` | Server-sent events `new-mail`: account, folder, count and up to three of the new unread messages |

## Accounts

| Route | What it does |
|-------|--------------|
| `GET /api/accounts` | List accounts (passwords are never returned) |
| `POST /api/accounts` | Add an account; `verify: true` tests IMAP and SMTP first |
| `PUT /api/accounts/:email` | Change an account. `color` (also on `POST`) is `blue`, `green`, `orange`, `purple`, `red`, `teal`, `pink`, `brown` or empty for automatic; anything else is `400` |
| `DELETE /api/accounts/:email` | Remove an account with its PGP key and S/MIME certificates |
| `POST /api/accounts/:email/check` | Signs in to IMAP and SMTP with the stored account, sends nothing. `{ "ok": true }`, or `{ "ok": false, "field": "imap"\|"smtp"\|"locked", "error": "…" }`. `404` for an unknown account, `429` after 20 checks a minute |
| `GET /api/active-account`, `PUT /api/active-account` | Read or set the active account |
| `GET /api/account`, `POST /api/account`, `DELETE /api/account` | Single-account form kept for older clients |
| `GET /api/goa/accounts`, `POST /api/goa/import` | List and import GNOME Online Accounts entries |
| `GET`/`POST /api/message/:id/snooze`, `GET /api/snoozed`, `POST /api/snoozed/:id/wake` | Snooze a message, list what is snoozed, wake it now |
| `POST /api/autoconfig` | Look up IMAP and SMTP settings for the domain of an address |

## Folders and messages

| Route | What it does |
|-------|--------------|
| `GET /api/folders` | Folder tree with special-use flags |
| `POST /api/folder`, `POST /api/folder/rename`, `DELETE /api/folder` | Create, rename, delete a folder |
| `GET /api/messages?folder=&limit=&offset=` | Message summaries, newest first by default. Add `order=asc` for oldest first. |
| `GET /api/message/:id?folder=` | One message: cleaned body, attachments, Cc/Bcc, authentication results, and `events` (bookings and dates found in the mail, each with a ready `ics`) |
| `GET /api/message/:id/thread?folder=` | The conversation of a message: `{ messages, truncated, failed }`, oldest first, the asked one marked `current`. At most 30 messages from the current folder, inbox, Sent and Archive. `503` when the mail server cannot be reached |
| `GET /api/message/:id/headers?folder=` | All headers |
| `GET /api/message/:id/attachment/:attachmentId?folder=` | Download an attachment |
| `GET /api/message/:id/attachment/:attachmentId/decrypted` | Decrypt a PGP-encrypted attachment |
| `GET /api/message/:id/attachment/:attachmentId/decrypted/info` | Describe it without decrypting |
| `POST /api/message/:id/flags` | Set or clear `\Seen`, `\Flagged` and other flags |
| `POST /api/message/:id/move` | Move to another folder (copy, check, then remove) |
| `DELETE /api/message/:id` | Move to Trash; delete for good only inside Trash |
| `GET /api/search?q=&folder=` | Search subject, sender, To and body. Add `order=asc` for oldest first. |

## Writing and sending

| Route | What it does |
|-------|--------------|
| `POST /api/send` | Send now or, with a date, schedule; applies the undo-send delay; `from` picks a sender address of the account. `pgp` or `smime` (`{ sign, encrypt }`, not both) protects the mail; if that is not possible, nothing is sent. `sendId` (8 to 64 letters, digits or hyphens) identifies the message: the same id is delivered once and answers the same again. `attemptedAt` is the time of an earlier attempt. `409` with code `send_unknown` means that the mail may already have been sent, `already_sent` that an earlier version was sent or is on its way, `withdrawn` that the user cancelled it in Scheduled mail; `resend: true` sends it anyway. See [send reliability](design/send-reliability.md) |
| `GET /api/scheduled`, `GET /api/scheduled/:id` | List or read scheduled mail. `status` is `pending`, `sent`, `failed` or `unknown` (it may already have been sent) |
| `POST /api/scheduled/:id/send-now` | Send a scheduled mail at once. A mail with status `unknown` needs the body `{ "resend": true }` |
| `DELETE /api/scheduled/:id` | Cancel a scheduled mail. With `?status=pending` (the status that was shown) it answers `409 status_changed` if that changed |
| `DELETE /api/deliveries/:id` | Remove a notice about a delivered mail without a copy in Sent |
| `POST /api/drafts`, `DELETE /api/drafts/:uid` | Save or delete a draft in the Drafts folder. `saveId` identifies one save; `replaceSaves` lists earlier ones whose answer was lost, and their copies are removed |
| `DELETE /api/drafts/by-save/:saveId` | Discard a draft by its original save ID while the IMAP UID is unknown. A queued save is retired and any already delivered copy is removed on sync. |

## Invitations

| Route | What it does |
|-------|--------------|
| `GET /api/message/:id/invitation?folder=` | The invitation in a message and its state in your calendar |
| `POST /api/message/:id/invitation/reply` | Accept, Maybe or Decline: sends the reply mail. Takes `sendId` and `resend` like `POST /api/send` |
| `POST /api/message/:id/invitation/add` | Add the event to your calendar |
| `POST /api/message/:id/invitation/remove` | Remove it again |

The three `POST` routes answer `409` with code `calendar_conflict`, and send and change nothing, when they would
replace or remove an event of another organizer, an event the sender of the mail does not organize, or a newer
copy. Repeat the request with `&confirm=1` after the user agreed.

## Calendar and contacts (CalDAV and CardDAV)

| Route | What it does |
|-------|--------------|
| `GET /api/contact-mail?address=` | The newest mail from or to up to ten addresses, in all folders except Junk and Trash |
| `GET /api/calendar/calendars`, `GET /api/calendar/events` | Calendars and their events for a time range. With `background=1` (reminder checks) a server failure answers `{ "failed": true }` instead of an error status |
| `PUT /api/calendar/event`, `DELETE /api/calendar/event` | Create, change or delete an event. With `create: true` the `PUT` never replaces an event and answers `409` when it is already there |
| `POST /api/calendar/import` | Import an `.ics` file |
| `GET /api/calendar/export?calendar=` | All entries of one calendar as one `.ics` |
| `GET /api/calendar/subscriptions`, `POST /api/calendar/subscriptions` | List subscribed public calendars (`id`, `name`, `host`); subscribe with `{ url, name? }`. `400` for an address that is not public `https`/`webcal`, `422` when it cannot be read as a calendar, `409` for a duplicate or more than ten |
| `PATCH /api/calendar/subscriptions/:id`, `DELETE /api/calendar/subscriptions/:id` | Rename (`{ name }`) or remove a subscription |
| `GET /api/calendar/subscriptions/:id/events?start=&end=` | Its events in a range of at most 400 days, read-only; `warning` when the copy is old or events are left out |
| `GET /api/tasks/lists`, `POST /api/tasks/lists` | Task lists (CalDAV collections that hold `VTODO`) as `{ configured, lists: [{ href, name }] }`; create one with `{ name }`. `background=1` as for calendars |
| `GET /api/tasks?list=` | The tasks of one list with `uid`, `href`, `etag`, `ics`, title, notes, due date, state, parent, repeat, `next` due date and alarms; `skipped` counts objects too large to show |
| `PUT /api/tasks/item` | `{ list, uid, ics, href?, etag?, create? }`. A change is written with `If-Match`, a new task with `If-None-Match: *`; `409` when the server copy differs |
| `DELETE /api/tasks/item?list=&uid=&href=&etag=` | Delete with `If-Match`; `409` when the server copy differs |
| `GET /api/contacts`, `GET /api/contacts/calendars` | Contacts and address books (`fresh=1` reads the book from the server, not the cache) |
| `PUT /api/contact`, `DELETE /api/contact` | Create, change or delete a contact |
| `POST /api/contacts/import` | Import a `.vcf` file |
| `GET /api/contacts/export?book=` | All cards of one address book as one `.vcf` |
| `GET /api/defaults`, `PUT /api/defaults` | The default calendar and address book of an account |

## Offline copy

When the mail server cannot be reached (connection refused, timeout, DNS failure, closed connection), these routes answer from the local copy and add `"offline": true`: `GET /api/messages`, `GET /api/message/:id`, `GET /api/message/:id/headers`, `GET /api/folders` and `GET /api/search`. A refusal by the server and a wrong password are still errors. Changing flags (`POST /api/message/:id/flags`), moving (`POST /api/message/:id/move`) and deleting (`DELETE /api/message/:id`) a message that is in the copy while the server cannot be reached change the copy at once and answer `{ "success": true, "queued": true }`; opening an unread message offline queues `\\Seen` the same way. A message whose body has not been copied yet answers `503` with `code: "offline_not_copied"`. Without a copy the error is the same as before. The same holds for `GET /api/calendar/calendars`, `GET /api/calendar/events`, `GET /api/contacts/calendars` and `GET /api/contacts` when the CalDAV or CardDAV server cannot be reached (`offline: true`; events are expanded for the asked range from the stored copy, with the same fields as online). Saving and deleting an event (`PUT`/`DELETE /api/calendar/event`) or a contact (`PUT`/`DELETE /api/contact`) in a collection that is in the copy change the copy at once and answer `{ "success": true, "queued": true }`; importing files still needs the server. Task lists, tasks, saving and deleting tasks behave the same way (creating a list needs the server); a queued change carries the `etag` it was read with, and `409` is answered when the copy already has another one. Binary attachment downloads can use a copied message. Drafts and folder changes can also queue. A direct send can queue after a retryable, unambiguous SMTP failure when IMAP is also unreachable.

| Route | What it does |
|-------|--------------|
| `GET /api/offline/status` | Per account: `state` (`waiting`, `syncing`, `idle`, `error`), folders, messages and bodies copied so far, bytes of message bodies on disk, `messageLimit` (bytes; a message larger than this keeps its row but not its body, 100 MB), `usage` (`mail`, `index` for database and sidecar bytes excluding DAV payloads, `dav` for calendar, task and contact data, `total` for mail plus database and sidecars; `estimate`: the size of messages listed so far within scope, which is about what the copy needs; `tooLarge`: how many messages are over `messageLimit`; `folders`: per folder `path`, `messages`, `bodies`, `bytes`, `tooLarge`), folders that failed, `done`, `paused` (`"low-disk"`, `"user"` or empty), the last run, the last error, `dav` (`state`: `off`, `syncing`, `idle`, `error`; counts of calendars, events, address books and contacts copied; collections that failed; the last error), and `changes`: how many offline changes wait (`pending`), how many could not be applied (`failed`) and a `failedList` with kind (`flags`, `move`, `delete`, `send`, `draft-save`, `folder-create`, `folder-delete`, `folder-rename`, `dav-put`, `dav-delete`), folder (or collection), uid and the reason. Next to `accounts`, `deliveries` lists mail that needs attention: `id`, `kind` (`no-copy`: delivered, no copy in Sent; `unknown`; `failed`), `account`, `to`, `subject`, `at` |
| `GET /api/offline/events` | Server-sent events: the same JSON as `status`, once at the start and again whenever it changes (throttled to about three per second while a copy runs). The app reads it with the normal token header; the token in the URL is accepted only for `/api/idle` |
| `POST /api/offline/dismiss-failed` | Body `{ "email": "<account>" }`, or the `x-account` header. Removes the changes that could not be sent from the list (`{ "dismissed": n }`); changes that still wait are kept |
| `POST /api/offline/pause` | Body `{ "email": "<account>", "paused": true\|false }` (or the `x-account` header). A paused account downloads nothing (no new mail, no calendars or contacts); changes made offline are still sent. `paused` in the status is then `"user"`. The choice survives a restart (`DATA_DIR/offline/paused.json`). Resuming starts a run; `400` without a boolean, `404` for an unknown account |
| `POST /api/offline/scope` | Body `{ "email": "<account>", "scope": "all"\|"12m"\|"3m", "skip": ["<folder path>", ...] }` (or the `x-account` header). `scope` limits the copy to mail of the last 12 or 3 months (by the date the server received it; mail outside it is removed from the copy and stays on the server); `skip` lists folders that are not copied (and are removed from the copy). INBOX is always copied. The default is `all` with no folder skipped. Saved in `DATA_DIR/offline/scope.json`, reported as `scope` (and `available`, every folder the server lists) in the status; starts a run. `400` for an unknown scope or a `skip` that is not a list of names, `404` for an unknown account |
| `POST /api/offline/sync` | Body `{ "email": "<account>" }`, or the account of the `x-account` header. Starts a copy run now (`202`); a request during a run queues exactly one more |

## Rules, preferences

| Route | What it does |
|-------|--------------|
| `GET /api/rules`, `PUT /api/rules` | Filter rules (validated; at most 200 rules) |
| `GET /api/preferences`, `PUT /api/preferences` | Undo-send delay, privacy switches, date format, spell check, grammar check (`grammarCheck`, `grammarPort`), download behaviour, conversation view (`conversationView`) |
| `POST /api/grammar/check` | Body `{ "text", "lang": "auto"\|"de"\|"en" }`. Only if the grammar switch is on. Sends the text (at most 20000 characters) to a LanguageTool server on `127.0.0.1` at the configured port (no other host, no redirects, 5 s timeout) and answers `{ matches: [{ offset, length, message, replacements, rule }] }`. `409` switch off, `413` too long, `503` no server running, `504` no answer in time, `502` bad answer |

## S/MIME

The `pgp` object of an S/MIME message has `kind: "smime"`. `verified` is `true` only when the
signature, the certificate chain, local revocation lists and the From address were checked, `false` for an invalid
signature, and `null` with a `reason` (`untrusted`, `address`, `expired`, `usage`,
`weak_algorithm`, `no_certificate`, `outside_encryption`, `several_signers`, `no_signer`,
`too_many_certificates`, `revoked`, `revocation_unknown`, `unsupported`, `not_checked`) in every other case.
`revocationChecked` records a conclusive check. A verified result includes `revocationExpires`, its
earliest expiry in Unix milliseconds. `notChecked` includes `revocation` for inconclusive checks.
`certificateChanged` (`{ issuer, notAfter }` of the earlier
one) stands when another certificate was known for the address before. `subject`, `issuer`, `notAfter`, `signerAddresses` and
`authority` describe the certificate. A message that cannot be opened has `decrypted: false`
and an `error` code. No route returns a private key.

| Route | What it does |
|-------|--------------|
| `GET /api/smime/status` | Own certificates of the account, lock state |
| `POST /api/smime/import` | Body `{ "file", "password", "passphrase" }`: a PKCS#12 file in base64 (at most 256 KB), its password, and the new passphrase for the stored key |
| `POST /api/smime/unlock`, `POST /api/smime/lock` | Unlock the key for 15 minutes, or lock it now (5 wrong tries lock the route for a minute) |
| `DELETE /api/smime/certificates/:fingerprint` | Remove an own certificate with its key |
| `POST /api/smime/lookup` | Body `{ "recipients" }`. Answers `{ found, missing }`: who has a certificate that is valid now |
| `GET /api/smime/recipients`, `DELETE /api/smime/recipients/:address/:fingerprint` | Certificates learned from verified signed mail |
| `GET /api/smime/revocations`, `DELETE /api/smime/revocations/:fingerprint` | List local CRL metadata or remove one by the issuing CA's SHA-256 fingerprint |
| `POST /api/smime/revocations` | Import a current signed CRL as base64 `file` and optionally its issuing certificate as base64 `issuer`. Each file can be DER or PEM up to 256 KB. Returns 409 for conflicting or older lists. See [revocation lists](design/smime.md#revocation-lists). |
| `GET /api/smime/authorities`, `POST /api/smime/authorities`, `DELETE /api/smime/authorities/:fingerprint` | Root certificates you trust. `POST` with `{ "file" }` only describes the certificate; with `"confirm"` set to its SHA-256 fingerprint, as that answer names it, it is trusted (`409` if it is another one) |

## OpenPGP

A message has a `pgp` object: `signed`, `verified` (`null`: unknown key), `signer` (key ID),
`signerAddresses` (certified addresses of the keys that verified; compare them with
`fromAddress`) and `outside` (`{ text, html }`: unprotected text, and whether an unprotected
HTML part was left out). Unprotected attachments have `outside: true`.

| Route | What it does |
|-------|--------------|
| `GET /api/pgp/status` | Own keys of the account, lock state |
| `PUT /api/pgp`, `DELETE /api/pgp` | Import or remove the account's own key |
| `POST /api/pgp/generate` | Create a passphrase-protected key for an account that has none |
| `GET /api/pgp/keys/:fingerprint/export?part=public\|private` | Own key as a file; a private key only when it has a passphrase |
| `PUT /api/pgp/keys/:fingerprint/default`, `DELETE /api/pgp/keys/:fingerprint` | Choose or remove one of several own keys |
| `POST /api/pgp/keys/:fingerprint/publish` | Body `{ "confirm": true }`. Uploads the public key to keys.openpgp.org and answers `{ token, status: { address: state } }` (`unpublished`, `pending`, `published`, `revoked`); `502` if the server refuses or does not answer |
| `POST /api/pgp/keys/:fingerprint/publish/verify` | Body `{ "confirm": true, "token", "addresses" }`. Asks keys.openpgp.org to mail a confirmation link to addresses of this key |
| `GET /api/pgp/keys/:fingerprint/wkd` | Web Key Directory paths for each address of the key |
| `GET /api/pgp/keys/:fingerprint/wkd/key?address=` | The binary public key with only that address, named as the directory expects |
| `POST /api/pgp/keys/:fingerprint/recovery` | Body `{ "passphrase" }`. Answers `{ phrase, file }`: a new recovery phrase and the private key encrypted with it; neither is stored (shares the limit of the unlock route) |
| `POST /api/pgp/restore` | Body `{ "file", "phrase", "passphrase", "replace" }`. Stores the key with the new passphrase. `{ restored: false, exists }` if the account already has it and `replace` is not `true` |
| `POST /api/pgp/unlock`, `POST /api/pgp/lock` | Unlock the key for 15 minutes, or lock it now (5 wrong tries lock the route for a minute) |
| `GET /api/pgp/publics`, `DELETE /api/pgp/publics`, `DELETE /api/pgp/publics/:fingerprint` | Public keys of other people |
| `POST /api/pgp/lookup` | Look up a public key for an address |
| `POST /api/pgp/find` | Search online (Web Key Directory, keys.openpgp.org) and import; only with the preference on |
| `GET /api/pgp/gnupg`, `PUT /api/pgp/gnupg` | Use the keys of the user's GnuPG, after consent |
