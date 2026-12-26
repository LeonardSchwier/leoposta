# Find and merge duplicate contacts

## Behaviour

- **Find duplicates** looks at the open address book. Cards belong together when they share an e-mail address or a name.
- The preview shows each group, the card that results and how many cards are deleted. Groups that share an address are ticked. Groups that only share a name are not ticked, because two people can have one name.
- Merging keeps the card with the most data and adds every address, number and other entry of the others. A different name, organisation, title or birthday goes into the notes. A second photo cannot be kept; the preview says so.
- The merged card is saved first. The others are deleted only after that worked.
- Before merging, the book is read again from the server. If a card of a group changed, nothing is merged.
- Distribution lists are left alone. Merging needs the server, not the offline copy.

## What is not merged

Ticked by default are only groups joined by addresses whose names fit together. Shown but never merged: cards in the vCard 2.1 format or with quoted-printable text, cards of two different versions, a result over 64 KB, and cards that a distribution list refers to. Grouped entries (for example a date with its label) move together.
