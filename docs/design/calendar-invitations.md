# Calendar invitations in mail: Add to Calendar, Accept, Maybe, Decline

Agreed with the owner on 2026-12-08 ("zusagen und absagen sowie add to
calendar"): one click adds an event from a mail to
the calendar, and invitations can be accepted, tentatively accepted or
declined, which sends the reply to the organizer.

## What the user sees

A mail that carries a calendar object (an inline `text/calendar` part or a
`.ics` attachment) shows an **invitation card** at the top of the reading
pane, above the body:

- calendar icon, event title, date and time in the local time zone (with
  the day; all-day events without a time), location, organizer;
- a status line: "Not in your calendar", "In your calendar", "Newer than
  your calendar copy", "You accepted / tentatively accepted / declined",
  "This event was cancelled";
- buttons:
  - `METHOD:REQUEST` with the account among the attendees: a linked group
    **Accept**, **Maybe**, **Decline** (the current answer is shown pressed);
  - any event that is not in the calendar: **Add to Calendar**; one that
    is there but older (lower `SEQUENCE` or older `DTSTAMP`): **Update in
    Calendar**; the same version: no add button;
  - `METHOD:CANCEL` and the event is in the calendar: **Remove from
    Calendar**.
- Without a CalDAV address the add buttons are replaced by a hint to set
  one up in Preferences; Accept / Maybe / Decline still send the reply.
- Errors are shown in the card (never a silent failure); buttons are
  disabled while a request runs and a double click acts once.

## Server

`server/lib/invitation.js` (pure):

- `findCalendarPart(parsed)`: the first `text/calendar` alternative or
  attachment of the mailparser result (inline part before attachment);
- `readInvitation(ics, ownAddress)`: `METHOD`, the first `VEVENT` (UID,
  SEQUENCE, DTSTAMP, SUMMARY, DTSTART/DTEND/all-day, LOCATION, ORGANIZER,
  ATTENDEEs with PARTSTAT), whether the own address is an attendee and its
  PARTSTAT; addresses compare case-insensitively without `mailto:`;
- `storableEvent(ics)`: the `VCALENDAR` without `METHOD` (CalDAV objects must
  not carry one, RFC 4791 §4.1) with every `VTIMEZONE` and the `VEVENT`s of
  that UID;
- `withPartstat(ics, ownAddress, partstat)`: the same with the own
  attendee's `PARTSTAT` set and `RSVP` removed;
- `buildReply({ ics, ownAddress, partstat, now })`: an iTIP `METHOD:REPLY`
  (RFC 5546 §3.2.3): `VEVENT` with UID, SEQUENCE, DTSTAMP (now), DTSTART,
  DTEND, SUMMARY, ORGANIZER and only the own `ATTENDEE` with the answer; a
  `RECURRENCE-ID` is kept when the invitation names one occurrence.

Routes (`server/routes/invitation.js`, under `/api`):

- `GET /message/:id/invitation?folder=&calendar=` → `{ invitation }` or
  `{ invitation: null }`; with `calendar`, also `stored: { href, etag,
  sequence, dtstamp, partstat } | null` (looked up by UID in that calendar).
- `POST /message/:id/invitation/add { folder, calendar }` → PUT the storable
  event (to the stored href when it exists).
- `POST /message/:id/invitation/reply { folder, calendar?, partstat }` with
  `partstat` one of `ACCEPTED`, `TENTATIVE`, `DECLINED`: send the reply mail
  from the account to the organizer (subject "Accepted: …", "Tentative: …",
  "Declined: …", a short text body and the `REPLY` as `text/calendar;
  method=REPLY`), saved to Sent like any sent mail; then, with a calendar,
  PUT the event with the own PARTSTAT (accepted, tentative) or DELETE the
  stored copy (declined). Refused when the method is not `REQUEST` or the
  account is not an attendee (400).
- `POST /message/:id/invitation/remove { folder, calendar }` for a cancelled
  event: DELETE the stored copy.

A UID is no proof that a mail belongs to the event it names. `stored` therefore also carries `event` (title, time,
organizer) and `conflict`: `organizer` (the organizers differ, or neither names one), `sender` (the mail is not from
the organizer) or `older` (lower SEQUENCE, or the same with an older DTSTAMP). A mail that changes nothing in the
event has no conflict. With a conflict the card asks first, and the routes refuse with `409 calendar_conflict`
unless `confirm=1` is given. The From address can be forged; the authentication warning of the message covers that.

The target calendar is the account's **default calendar** (below), else the
first calendar selected in the Calendar view (`src/lib/calSelection.ts`),
else the first calendar of the account.

A UID with a comma, a semicolon or a backslash is written escaped for a new
event. An event the server already holds keeps the form it has there, also when
it is not escaped: the form is part of the identity on such a server.

## Default calendar and default address book

Asked for on 2026-12-08: a calendar and an address book can be set as the
default, per account (calendars and address books belong to the account's
DAV server).

- Preferences > "Calendar & Contacts": two selects for the active account,
  "Default calendar" and "Default address book", each listing the account's
  calendars / address books plus "First in the list" (no default).
- Stored server-side in `/api/preferences` as `defaultCalendar` and
  `defaultAddressBook`: objects from account id to collection URI (at most
  50 accounts, URIs up to 1024 characters; anything else is refused, 400).
- Used for: new events and ICS imports in the Calendar view, Add to Calendar
  and Accept/Maybe from a mail (calendar); new contacts (address book). The
  pickers in those dialogs start on the default and can still be changed.
- A default that no longer exists on the server is ignored (the first one is
  used) and shown as "(missing)" in Preferences, never an error.

## Limits (first version)

- One event per mail (the first UID); a mail with several events gets the
  card for the first and the others stay importable from the Calendar view.
- No counter-proposals (`COUNTER`), no delegation, no reply comment.
- The answer is remembered in the calendar copy (PARTSTAT); a declined
  invitation that is not stored shows its buttons again after a reload.

## Tests

- `server/lib/invitation.test.js`: part detection, own attendee, PARTSTAT,
  storable event without METHOD and with VTIMEZONE, REPLY content,
  RECURRENCE-ID, folding and escaping, hostile input in linear time.
- Route tests with the fake IMAP client and a fake DAV server.
- Real stack (`tests/e2e-real/invitations.spec.ts`), Radicale + SMTP sink:
  Add to Calendar puts the event on Radicale; Accept sends a REPLY with
  `PARTSTAT=ACCEPTED` to the organizer (SMTP sink) and stores the event with
  it; Decline sends `DECLINED` and removes the stored copy; a CANCEL mail
  removes it; an updated invitation offers Update; without CalDAV only the
  reply is sent.
