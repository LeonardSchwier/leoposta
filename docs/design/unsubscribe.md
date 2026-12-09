# Unsubscribe from newsletters

Asked for by the owner on 2026-12-08: a button at the top of an opened
newsletter that leads straight to its unsubscribe link.

- Sources, safest first: the `List-Unsubscribe` header (RFC 2369; `https:`
  and `mailto:` entries, `List-Unsubscribe-Post: List-Unsubscribe=One-Click`
  from RFC 8058 is recorded) read on the server (`server/lib/unsubscribe.js`,
  returned as `unsubscribe` with the message); only without it, a link in the
  mail whose text, title or aria-label says unsubscribe in English, German,
  French, Spanish, Italian, Dutch, Swedish, Czech or Polish, or an https URL
  on or after such a line in a plain-text mail (`src/lib/unsubscribe.ts`,
  parsed in an inert `DOMParser` document, nothing runs).
- Only `https:` URLs without credentials and at most 2048 characters, and
  `mailto:` with a plain address, are offered.
- The banner above the body says "Newsletter from <sender>" with an
  **Unsubscribe** button; its tooltip shows the URL or the address. `https:`
  opens in the browser (the desktop shell hands `_blank` to `xdg-open`);
  `mailto:` opens Compose with the address, subject and body from the link,
  to be checked and sent.
- In the Junk folder the banner only warns that unsubscribing from spam
  confirms the address, and offers no button.
- The fields of an opened message that must survive list refreshes are one
  list now (`src/lib/loadedFields.ts`); `openMessage.ts` must fill every one
  of them (a type error otherwise), so a new field cannot be dropped again.
- No one-click POST from Leoposta itself in this version.
