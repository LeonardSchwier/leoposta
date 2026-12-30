# What Leoposta can do

This page lists what is built and works today. What is still open is in
[ROADMAP.md](../ROADMAP.md). How it is built: [ARCHITECTURE.md](../ARCHITECTURE.md).
How it protects you: [SECURITY.md](../SECURITY.md).

## Mail

- IMAP and SMTP with any number of accounts; an account can be added by hand or
  imported from GNOME Online Accounts. Server settings can be looked up from the address. The settings can be exported and imported, without passwords. TLS is required for every server except the
  local machine.
- Folder tree with the usual special folders and your own; create, rename, delete,
  drag mail onto a folder. **Scheduled** (mail waiting to be sent) sits under Sent.
- Message list with sender, subject, preview, date, unread dot and star; a virtual
  list keeps large folders fast. Click, Ctrl/Shift-click and Shift+arrow select
  several messages. Use **Date** next to Search to switch between newest first
  (the default) and oldest first.
- **All Inboxes** (with two or more accounts): the inboxes of all accounts in one
  list, newest first, with a colour per account (Preferences > Accounts). Every
  action works on the account of the message; search and drag onto a folder are not
  offered there.
- Reading pane with cleaned HTML, inline images (`cid:`), attachments (save with a
  dialog, image and PDF preview), all headers, the chain of servers a message passed.
  Hover over a link or focus it with the keyboard to see its destination in the
  bottom-left corner.
- Conversation view (off by default): the reading pane shows up to 30 related messages from the current folder, Inbox, Sent and Archive or All Mail,
  your replies from Sent included, matched by Message-ID and References. Needs the mail server.
- Reply and Reply all include threading headers when a Message-ID is available. Forward starts a new thread. Quoted mail keeps supported formatting; Compose with rich text, Cc/Bcc, signature, drafts, recipient
  autocomplete from your contacts.
- Several sender addresses per account, each with its own name, and multiple catch-all
  domains per account. Replies use the address the mail was sent to.
- Format with the bar above the text: bold, italic, underline, lists, links,
  text size and colour, and **Remove formatting**.
- Paste formatted text into new mail or replies to keep emphasis, links, lists
  and tables. Pasted images and external styles are removed. For Markdown,
  choose **Format Markdown** to render it or **Paste as text** to keep the
  source. Escape cancels the paste. Formatted messages include a plain text copy.
- Send now, **Undo send** (30 seconds by default, 0 turns it off), or schedule for a
  date and time. A scheduled mail that fails for a temporary reason is retried.
- If the connection breaks while a mail is being sent, Leoposta looks for it in Sent. If
  it is not there, the mail may still have gone out: Leoposta says so and does not send
  it again unless you choose **Send again**. A delivered mail without a copy in Sent
  gives a notice.
- Archive, delete (to Trash, for good only from Trash), move, star, mark read or unread.
- Snooze: a message waits in the folder "Snoozed" and comes back unread at the chosen time (while Leoposta runs).
- Search the current folder by subject, sender, To or body. Ctrl+K filters commands, folders and up to 40 loaded messages.
- When the inbox list loads, the first matching enabled rule can move, star or add an IMAP keyword to new arrivals. The first load establishes a baseline. Regular expressions have a time limit.
- One-click unsubscribe for newsletters that offer it.
- Notifications for new mail (Preferences > General, off by default): choose the
  folders per account. They arrive while Leoposta is open in a supported browser or on Linux desktop.
- Spell check in the editor (language chosen automatically or by you).

## Privacy and safety (Preferences, each can be switched)

Tracking protection, link protection, authentication warnings (SPF/DKIM/DMARC),
simplified view. Remote images are blocked until you allow them. Details and tests:
[SECURITY.md](../SECURITY.md).

## OpenPGP

Sign and encrypt with your own keys or, after you agree, with the keys of GnuPG.
A key can be created or imported per account, and saved as a backup file.
Several own keys per account, a 15-minute unlock renewed on use or a status check, encrypted
attachments, public keys of others with lookup. On request (off by default) a
missing key is searched at the mail domain and on keys.openpgp.org. The header of a mail names who signed
it and warns when that is not the sender. Content that is not covered by the signature
or the encryption is shown apart. An answer to a decrypted mail has Encrypt on.

Your own public key can be published, only when you ask and confirm it: uploaded to
keys.openpgp.org (with the confirmation mail for your address), or saved as the files of a
Web Key Directory for a domain whose web server you control. A recovery file, encrypted
with a generated recovery phrase that is shown once, brings the private key back even if
the passphrase is forgotten. Details: [design](design/key-publish.md).

## S/MIME

Import your certificate as a PKCS#12 file (.p12, .pfx) per account. The private key is
stored encrypted with a passphrase you choose; an unlock lasts 15 minutes. Sign, encrypt,
or both, for each mail; Compose offers S/MIME next to OpenPGP once a certificate is there.
A verified signature requires the sender's address, a valid signature and a trusted certificate
chain with current local revocation lists. Import the lists for each issuing authority in
Settings → Accounts → S/MIME. The certificate of a sender is learned from a verified signed
mail and then used to encrypt to them. You can add the root certificate of a company or
school after you compare its fingerprint. Limits: [design](design/smime.md).

## Calendar and contacts (CalDAV and CardDAV)

- Calendar with month, week, day, agenda and year views; week and day have an
  hourly grid, and a click on an hour starts an event; events can be dragged and
  resized with the mouse; events that span several days;
  repeating events (daily, weekly, monthly, yearly); several calendars.
- Invitations in mail show a card: Accept, Maybe, Decline (the reply is sent for you)
  and Add to calendar.
- Events found in mail: a booking with schema.org markup, or a date with a time in the text (German and
  English), can be added to the calendar with one click. Nothing is added unasked, and nothing is offered in
  Junk or for a sender that fails authentication.
- Subscribe to a public calendar by its address (`.ics`, `webcal:`), read-only, up to
  ten; fetched again when you open the calendar and the copy is older than an hour.
- A Join button for Teams, Zoom, Google Meet, Webex, Jitsi and Nextcloud Talk in the event and on the invitation card.
- The contact list shows up to 100 matches by sender, To or Cc across selectable folders, excluding folders marked Junk or Trash.
- Contacts have several addresses and numbers, a birthday and a photo.
- **Find duplicates** in an address book, with a preview before the merge.
- Change or delete one date of a repeating event, or the whole series.
- Event reminders, stored in the event. While Leoposta is open they show as a
  card and, with permission, as a system notification.
- Tasks, synchronised both ways over CalDAV (`VTODO`): several lists (and new ones),
  due date and time, steps (subtasks), daily to yearly repeats, reminders and notes.
  Properties that other apps wrote are kept, and edits use version checks to detect changes made elsewhere. Works offline for existing lists.
- Contacts with several address books; you choose the default calendar and address book.
- "Add to Contacts…" in the More menu of a message adds its sender or a recipient.
- Import of `.ics` and `.vcf` files.
- Export a calendar as one `.ics` or an address book as one `.vcf`. The export
  needs the server; it does not use the offline copy.

## Offline

The PWA service worker caches the app shell. When the browser reports it is
offline and cannot reach the backend, ordinary outgoing messages and attachments
wait in IndexedDB. The app attempts delivery on startup and reconnect. Signed
and encrypted messages require a live connection.

Reading requires a reachable Leoposta backend. If the mail server is unavailable,
the backend can serve copied folders, lists, bodies, headers and attachments.
Offline search indexes up to 200,000 characters of extracted text per message.
Messages over 100 MiB keep metadata only by default. A missing body needs a
connection. Conversation lookup, snoozing and invitation responses also need
live servers.

The backend queues flag changes, moves, deletes, folder changes and draft saves.
A queued draft appears in Drafts after replay. A direct send can wait in the
backend outbox after an eligible SMTP failure when IMAP is down too. Undo Send
uses the scheduler. Offline edits in copied calendars, task lists and address
books can sync later. Conflicting edits can result in separate copies.

Preferences > Offline shows progress, waiting and failed changes, storage by
account and folder, and an estimate based on messages listed so far. Choose
all mail, 12 months or 3 months and exclude folders other than Inbox. Scope
changes remove local copies only. Pause stops new copy runs from downloading
mail and DAV collections while allowing queued changes to replay. Resume or
Sync now requests another pass. See [offline sync](design/offline-sync.md).

## The app

- Web app that installs as a PWA, and a Tauri desktop app with a GNOME look
  (header bar, window controls, light and dark follow the system).
- Account health (Preferences > Account Health): per account, what does not work (mail
  sign-in, sending, copying mail, calendars and contacts, changes that were not sent),
  what it means and actions such as checking again, resuming sync or opening account settings.
- Preferences: General (date and time format, writing, sending, inbox sync), Accounts,
  Privacy & Safety, Rules. Dialogs close with the X in their header or with Esc.
- Update banner in the desktop app when a new version was installed: Restart or Later.

## Keyboard

| Key | Does |
|-----|------|
| Ctrl+K | Command palette |
| `/` | Search |
| Ctrl+, | Preferences |
| `?` or Ctrl+? | List of shortcuts |
| F10 | Main menu |
| N, C or Ctrl+N | New message |
| J / K or ↓ / ↑ | Next / previous message |
| Shift+↓ / Shift+↑ | Extend the selection |
| R | Reply |
| A | Archive |
| D or Delete | Delete |
| S | Star or unstar |
| U | Mark read or unread |
| V | Move to a folder |
| ← / → on a divider | Make the column narrower or wider (Shift: larger steps) |
| Home / End on a divider | Narrowest / widest column |
| Ctrl+Enter | Send (in Compose) |
| Esc | Close the dialog, or deselect |

The dividers between the folder column, the message list and the reading pane are reached with Tab. A width set with the keyboard is kept like a dragged one.

The list in the app (`?`) is the source; this table copies
[`shortcuts.ts`](../src/lib/shortcuts.ts).
