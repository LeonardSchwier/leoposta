# Events found in mail

## Behaviour

- An open message that names a booking or an appointment shows a card above the text: title, date and time,
  place, and "Add to Calendar". Nothing is stored before the button is pressed.
- The event goes into the default calendar of the account that has the message (also in All Inboxes). Without a calendar (CalDAV) there is no card.
- A second "Add" of the same event says that it is already in the calendar. It never replaces the stored event.
- No card: in Junk, with the `$Junk` flag, when the sender fails authentication (DMARC fail, or SPF fail
  without a DKIM pass), while a draft is edited, and when the mail has a calendar invitation (that card
  is enough). The authentication rule applies even when the warnings are switched off in Preferences.

## Bookings

schema.org JSON-LD and microdata of these types: flight, train, bus, lodging, restaurant, event and rental car
reservations. Cancelled reservations are skipped. A plain `Event` without a reservation is skipped, because
advertisements use it. At most five per mail.

## Dates in the text

Used only when there is no booking and the mail is not bulk mail (no `List-Unsubscribe` header of any form).

- A date and a time of day are both needed. A date alone (invoice date, "valid until") is not offered.
- Dates: `12.01.2027`, `12.1.`, `12. Januar 2027`, `January 12, 2027`, `12th of January`, `2027-01-12`.
  `1/12/2027` is not read, because day and month cannot be told apart.
- Times: `14 Uhr`, `14:30`, `3 pm`, ranges such as `14 bis 16 Uhr`. A time with `UTC`, `CET` or `CEST` is
  converted, also as `(UTC+2)`. A time with another zone or offset is skipped. All other times are stored as floating local time.
- A missing year is the next such day after the mail date, at most 300 days ahead.
- The time must be more than two hours after the mail was sent.
- Quoted lines, the signature, Outlook reply headers, HTML quotes and forwarded originals are not read.
- The German word "am" after a time is not read as a.m.
- At most three per mail. The title is the subject, and the card shows the line where the date was found.

## Safety

Mail HTML is only tokenized (`htmlparser2`), never run. Sizes are bounded: 1 MB of HTML, 100 KB per JSON-LD
block, 40 000 characters of text, and limits on depth and item count. Dates are read with a tokenizer, not
with one large regular expression. Nothing is loaded from the network.

## Where

- `server/lib/mailDates.js`, `mailMarkup.js`, `mailEvents.js`: the message view carries `events`.
- `src/lib/mailEvents.ts` decides what is offered; `src/components/FoundEvents.svelte` shows it.
- Adding uses `PUT /api/calendar/event` with `create: true` (`If-None-Match: *`). Offline it waits like any
  other new event: it is refused when the copy already has it, and it is dropped on sending
  when the server already has it.

## Limits

- An appointment without a time of day is not found.
- The card does not know about an event before you press "Add".
