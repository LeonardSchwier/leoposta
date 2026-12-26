# Add a sender or recipient to the contacts

## Behaviour

- The "More" menu of an open message has "Add to Contacts…".
- The dialog lists each address of From, To, Cc and Bcc once. The sender is selected first.
- The name is filled in from the sender's display name. Recipients arrive as addresses only, so their name starts empty.
- The address book is the account's default, then the first one.
- If an address book already holds the address, the dialog names the book. Saving then needs "Add Anyway". The button stays disabled until that check is done.
- Without a CardDAV server the dialog says how to set one up. A server without an address book is named as such. Both offer no form.
- A failed duplicate check is shown and does not block saving.
- An offline save is queued and the dialog says so.

## Not included

Editing the existing card. The Contacts view does that.
