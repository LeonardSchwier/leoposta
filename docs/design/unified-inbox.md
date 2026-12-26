# Unified inbox and account colours

## Behaviour

- "All Inboxes" stands above "Inbox" in the sidebar (and in the command palette)
  only when there are two or more accounts.
- It lists the INBOX of every account, newest first.
- Each row carries a coloured bar in the colour of its account, named for screen
  readers and as a tooltip.
- Open, reply, forward, star, read, archive, junk, delete, Undo and a selection
  over several accounts act on the account of each message.
- "Move to…" is offered only when the selected messages belong to one account:
  folders differ between accounts.
- Search and drag onto a folder are not offered in this view.
- The account switcher and the folder list follow the account of the opened
  message. Reply, Forward and "Move to…" on another row do not change them.
- A message being written keeps the account it was opened in (send, draft,
  signature, sender address, PGP).
- An account that cannot be loaded (error, locked password) is named above the
  list. The others stay.

## Colour

Preferences > Accounts > Colour: Automatic (by the position of the account) or one
of eight named colours. The server stores it with the account and refuses other
values. It is part of the settings export.

## How it works

The browser asks `GET /api/messages` once per account with `x-account`; the API
does not change. In this view a row id is `<uid>~<address>`, because two
mailboxes use the same numbers. The API client turns it back into the number and
the `x-account` header, so a message route cannot reach another account.

## Paging

Each account loads pages of 50. A message is shown only if no account with more
pages could still have a newer one. "Load more" asks only the accounts that set
that limit.

## Refresh and cost

No timer and no connection is added. The view reloads when the existing refresh
fires (the stream or interval of the account that was active when the view was
opened), when the window gets the focus, and on a new-mail notice if
notifications are on, and after reconnecting. With "Automatic" refresh, new mail of another account can
therefore wait until the next of these events. With refresh off it reloads only
when you open the view.
