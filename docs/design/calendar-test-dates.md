# Calendar dates across test time zones

The DAV browser journeys show a calendar in Europe/Berlin. The test process may run in UTC or another zone. On 30 December after 23:00 UTC, the day view correctly opened 31 December while the test put Planning on 30 December. Both clients on both IMAP layouts missed Planning. The failure was reproduced locally with a UTC process and the normal Berlin browser.

Use a shared zone and take the civil day in that zone from an instant. Represent it as a local calendar date at noon so the existing local day, month, weekday and year helpers keep the expected components. Use it when choosing the opening day, week, month or year. Keep event offsets, actual instants and server-side deadlines unchanged. A fixture with an explicit future year which never selects a day in the open view can still choose its own year.

Keep the live day and agenda scenario. Add a deterministic browser case spanning the end of the year, with a Sunday to Monday boundary and a changed calendar month. Exercise the same placement and creation checks, verify the event on Radicale and check the following day. Verify summer time, leap day and both winter and summer UTC date boundaries directly. The fix belongs entirely to test setup.
