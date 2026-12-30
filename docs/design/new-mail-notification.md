# Notification for new mail

Covers the roadmap items "Notification for new mail" and "Choose which mail
notifies". Event reminders will reuse the delivery part.

## What the user sees

- Preferences > General > Notifications: a switch "Notify me about new mail",
  off by default. Turning it on asks the system for permission; if it is
  refused, the switch stays off and the pane says why.
- Below the switch, per account: the folders that notify. INBOX is ticked by
  default, everything else is not.
- One notification per new unread message: sender as title, subject as body.
  More than three new messages in one check give one summary ("5 new messages")
  per account and folder.
- Clicking a browser notification brings Leoposta to the front and opens that
  account and folder. The desktop notification only informs, and so does one in
  a browser that shows notifications only through the service worker (mobile).
- Nothing is shown for mail that was already there when watching started, for
  mail that is already read, or while the switch is off.
- Notifications work while Leoposta is open (window, tab or installed PWA). Push
  to a closed app is out of scope.

## How it works

- The backend watches, not the page: the page only shows the account on screen.
  `server/lib/newMail.js` has its own connection per account and keeps per
  folder the UIDVALIDITY and the highest UID seen. A check opens the folder
  read-only and fetches UIDs above that one (envelope and flags).
- The first check of a folder, and a changed UIDVALIDITY, only record the
  position. So neither a backend restart nor switching the setting on announces
  old mail. Mail that arrives while no page listens (a reload, a sleeping
  laptop) is announced at the next check, if it is still unread.
- The watcher runs only while a page listens on `GET /api/new-mail/stream`
  (server-sent events) and checks every 60 seconds
  (`LEOPOSTA_NEW_MAIL_INTERVAL_MS`). The page also asks for a check when the
  IDLE stream of the open account reports new mail, so the open account is
  announced at once.
- Accounts with a locked password are skipped. A folder or account that fails
  is logged and tried again at the next check; it does not stop the others.
- Settings are stored by the backend (`ui-state.json`). Another window picks up
  a change when it gets the focus. Permission is per browser; Preferences says
  so when the switch is on but this browser may not notify.
- After a refused login the wait doubles up to 30 check intervals, after any
  other failure up to 5. Accounts are checked independently.
- Delivery: in a browser the Web Notification API; in the desktop app a Tauri
  command `notify` (WebKitGTK has no Web Notification support for a page).
- Several open windows each receive the event. A notification carries the tag
  `account/folder/uid`, so the browser shows it once.

## Privacy

Sender and subject appear on the screen and in the system's notification
history. That is why the switch is off by default.

## Linux integration test

After `npm run tauri -- build --no-bundle --ci`, run `tests/desktop/native-notification.sh`.
It starts the built Tauri application with a temporary profile, Xvfb, a private D-Bus session and
an isolated mail stack (48 by default). AT-SPI activates the actual preferences checkbox. The test
delivers mail through SMTP and verifies the notifying process ID, sender and escaped subject at
the freedesktop notification service. The message present before opt-in must stay silent.
