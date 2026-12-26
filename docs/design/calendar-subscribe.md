# Subscribe to a public calendar

A calendar that is published as an `.ics` file can be shown in the Calendar view.
It is read-only and needs no CalDAV account. Subscriptions are the same for all accounts.

## Address and fetch

- `webcal:` and `webcals:` become `https:`. Only `https` on the standard port, without
  user name, to a host name is accepted.
- The server fetches with `server/lib/publicFetch.js`: every address of the name must be
  public, at connect time and after each redirect (at most two).
- Deadline 10 seconds, at most 2 MB, 5000 events and 1000 characters for a repeat rule.
  At most 10 subscriptions.

## Storage and refresh

- `subscriptions.json` in the data directory holds id, address and name (atomic write,
  mode 0600). An address can contain a secret key, so it is not logged and the list
  route returns only the host.
- The calendar text is kept in memory only.
- There is no timer. A copy older than one hour is fetched again when the Calendar view
  asks for events. After a failure the next try is after one minute, and the last copy
  is shown with a warning. After a restart with the calendar server unreachable,
  there is no copy and the view shows the error.

## Expansion

One request returns at most 2000 occurrences and works for at most 1.5 seconds.
A range longer than 400 days is refused. In a repeat rule, each BY value counts once and
impossible values are ignored. The view shows a note when events are missing.

## Read-only

The events have no edit, delete or drag. A click opens their details. There are no
reminders for them.

## Test stack

`LEOPOSTA_CALENDAR_SUBSCRIBE_URL` replaces the network fetch: `https://host/path` is read
from `<url>/host/path`. The checks of the address stay in force. Only the end-to-end
stack and tests set it.
