# Send reliability

Four risks from an earlier review: an editor in another window was released at
start, a crash or a lost answer could send mail twice, a missing Sent copy was
invisible, and IndexedDB connections stayed open.

**Rule:** when it is not known whether a mail went out and it cannot be checked,
it is never sent again automatically. It stays visible, says that it may already
have been sent, and the user decides.

## Was it sent?

| What happened | Result |
|---|---|
| The server answered 4xx, or the connection failed before the mail text | Not sent. Tried again as before |
| The server answered 5xx | Not sent. Failed with the reason |
| The connection was lost, or Leoposta stopped, after the mail text began | Unknown. Look for the Message-ID in Sent |

`smtpTransport` (`server/lib/mailBuild.js`) notes when the mail text starts to go
to the socket. The error code alone cannot tell: nodemailer reports a lost
connection the same way in both cases.

A copy in Sent proves the delivery, because Leoposta writes it only after the
server accepted the mail (some providers write it themselves). No copy proves
nothing, so the outcome stays unknown.

## Every send has an identity

- **`POST /api/send`** takes a `sendId`, created by Compose and kept when the
  message moves to the browser outbox. `server/lib/deliveries.js` writes the id, a
  hash of the content and the Message-ID to `sends.json` before SMTP starts. If
  that cannot be written, nothing is sent. The same id again returns the first
  answer. Other content under a delivered id answers `409 already_sent`; an
  unknown outcome answers `409 send_unknown`. `resend: true` sends it anyway, for
  one attempt, with the same Message-ID if the content is the same.
- **A request that is only held** (Undo Send, a later time) is recorded as `held`,
  not as sent. A retry looks at the mail in `scheduled.json`: it waits (same answer),
  was sent (done), failed or was cancelled (not sent, so it is sent now), or is
  unknown (the user is asked, also after the mail was discarded).
- **A changed version** marks the held one with `replacedBy` and removes it only after
  the new one was accepted. A marked mail is not sent. If the new version was not sent,
  the mark is removed; if that is unknown, the old version becomes `unknown`. After a
  crash the same rules are applied from the two files.
- **The record is kept for 30 days.** The browser also sends the time of its first
  attempt. An attempt older than the record is unknown, not new.
- **Scheduled and held mail** gets `sendingAt` in `scheduled.json` before SMTP. A
  mail that still has it after a restart becomes `unknown`.
- **The backend outbox** marks its operation as started and syncs the database to
  disk before SMTP. A mail it cannot deliver, or whose outcome is unknown, is also
  put into Scheduled mail, so dismissing the list of changes does not delete the text.
  If that file cannot be written, the operation stays with its result and is tried
  again. If the server refuses to search Sent, the mail is unknown, not waiting.
- **Replies to invitations** use the same record. The card keeps the `sendId` until
  the answer is confirmed.
- **Mail from an older version** has no `tracked` mark (scheduled mail, backend
  outbox) or no `sendId` (browser outbox). It is unknown if a send may have been
  running: after a lost connection, with a Message-ID but no recorded attempt, or
  when its next attempt was already due. In both outboxes it is always asked about.
- **Drafts:** a queued draft is looked up by its Message-ID before `APPEND`. If the
  answer to Save Draft was lost, the next save names the earlier one, and the
  server removes that copy after the new one is stored.

If Sent could not be read, an unknown mail is checked again on every scheduler tick.

## Sent copy

The answer to a send does not wait for the Sent copy. The filing is recorded in
`sends.json` together with the delivery. If the answer to `APPEND` is lost, the
Message-ID is looked up before a second try. If there is no copy, a notice stays in
the app until it is dismissed. It says that the mail was delivered and has no
action to send it. Notices, unknown and failed mail are part of
`GET /api/offline/status` and its event stream (`deliveries`).

## Editor in another window

The window that has a queued message open holds a Web Lock for that message. The
browser frees it when the window closes or crashes. Start and every flush release
only the messages whose lock is free. The flush takes the same lock while it sends,
so a message cannot be opened in the middle of a send.

Web Locks do not exist in old browsers and on plain `http://` addresses other than
localhost. There, nothing can tell a live window from a dead one, so a held message
is never released by itself. It stays in "Unsent messages" and Edit gets it back.
The `sendId` still stops two windows from sending the same message twice.

## Decisions and limits

- A scheduled mail with an unknown outcome was repeated up to three times before.
  It now waits for the user. In return, a connection lost before the mail text is
  now known to be harmless and gets all its retries.
- `sends.json` holds no mail text. It holds subject and recipients of a mail only
  while its Sent copy is unconfirmed.
- The app does not write a missing Sent copy later: the text of a delivered
  message is no longer stored.
- A Bcc copy of an encrypted mail that was cut off is reported as failed.
- After the update the user may be asked about a mail that never went out. That is
  the price for never sending one twice.
