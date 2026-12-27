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
  unknown outcome answers `409 send_unknown`, a mail the user cancelled
  `409 withdrawn`. `resend: true` sends it anyway, for
  one attempt, with the same Message-ID if the content is the same.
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

## States of a record

A record in `sends.json` belongs to one `sendId`. It has the hash, the Message-ID, a
state and the id of its attempt. The copy of the mail in `scheduled.json`, if there
is one, is more exact than the state, except that `done` is final.

| State | Meaning | Changes to |
|---|---|---|
| `started` | A direct send may be running | `done`, `queued`, `unknown`; removed (or the earlier record is put back) after a clear refusal |
| `held` | Given to `scheduled.json` (Undo Send, a later time) | `done` when it goes out or is found in Sent, `withdrawn` or `unknown` when the user discards it |
| `queued` | Given to the backend outbox | `done` when a failed or unknown copy is sent from Scheduled mail or found in Sent, `withdrawn` or `unknown` when the user discards its copy there |
| `unknown` | It may have been sent | `done` when it is found in Sent. A confirmed repeat makes a new record |
| `withdrawn` | The user cancelled it or took it back before it was sent | A confirmed send makes a new record |
| `done` | The mail server accepted it | Final |

What the same `sendId` gets the next time:

| Copy in `scheduled.json` | Record | Same content | Other content |
|---|---|---|---|
| any | `done` | the first answer | `409 already_sent` |
| `pending` | not `done` | the first answer | replaces it; `409 already_sent` if it is being sent now |
| `failed` | not `done` | sent | sent |
| `unknown` | not `done` | `409 send_unknown` | `409 send_unknown` |
| `sent` | becomes `done` | success | `409 already_sent` |
| none | `held` | sent (Leoposta stopped before the mail was held) | sent |
| none | `queued` | the first answer | `409 already_sent` |
| none | `withdrawn` | `409 withdrawn` | `409 withdrawn` |
| none | `started`, `unknown` | success if it is in Sent, else `409 send_unknown` | `409 already_sent` or `409 send_unknown` |

`resend: true` sends in place of every 409. A discarded mail that was `unknown` stays
`unknown`, because it may have been sent.

### A new attempt while a copy is in Scheduled mail

The copy gets `replacedBy` with the id of the attempt. While the attempt runs, the
copy cannot be sent, cancelled or changed. The mark names the attempt, not the
Message-ID, because a repeat with the same content has the same Message-ID. After the
attempt, after a crash and on every scheduler tick:

| Record of that attempt | The copy |
|---|---|
| `done`, `queued`, `withdrawn`, or `held` with its own copy | is removed |
| `started`, `unknown` | becomes `unknown` and keeps the mark |
| `held` without its own copy | `pending` becomes `failed`, the rest stays; keeps the mark |
| none (refused, or stopped before the start) | `pending` becomes `failed`, the rest stays; the mark is removed |

A copy with status `sent` is never changed or removed; only the mark goes. A waiting
mail that the user changed becomes `failed`, not `pending`: the outdated version must
not go out by itself. It stays visible with its text.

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
