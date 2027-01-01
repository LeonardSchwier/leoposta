# Editing and deleting a complete CalDAV series

Both apps must agree on which dates a person will see after moving a
meeting to a different time. If Tuesday was deleted it must stay deleted.
If Wednesday was rescheduled independently, retain its actual time and
title. Preserve the master identity and all other resources, including a
second series in the same calendar. Confirm deletion of the entire series.
Cancelling must be a read-only operation. Require the current strong ETag
on each Android write. Verify the calendar by a second DAV client.

The [shared example](../contracts/calendar-series.json) contains floating
local times. Start on day 5 at 09:00 for half an hour, repeat daily five
times, exclude day 6, and move the meeting on day 7 to 14:00 for one hour.
Edit the series from day 8 to start at 10:00 and end at 10:30. Give the
master its new title. Expect the new time on days 5, 8 and 9. The exclusion
and the identity of the exception now refer to 10:00. The actual meeting
at 14:00 stays where it was. Also shift the shorter series with only an
exclusion. Its second day remains empty. Deleting the first series after
reopening removes its exception too. Leave the other series and an
unrelated appointment unchanged.

## Android boundaries

Use the same validated transformation for a writable master with exclusions
and one with detached instances. Keep the date, type, time zone and rule
fixed while changing the start time of such a series. A detached occurrence
that inherited the original start moves with the master. Preserve a custom
duration. A moved occurrence retains both of its actual timestamps. Keep
unknown fields, alarms, folding and unrelated components intact. A
title-only change does not adjust recurrence values.

Refuse unsafe time or rule edits before any upload, including ambiguous
or nonexistent local times, mixed time bases, unsupported rule parts,
additional dates, mismatched identities and inconsistent components.
Check both endpoints of regular repeats as well as detached instances.
A long series with a named zone can only move to times that are safe
across that zone's future transitions. With a fixed `UNTIL`, moving the
start later can put the last occurrence past the cutoff. Restrict changes
in this case to fields other than the two timestamps and the rule.
Keep values in the form on failure and let the user correct them. Ordinary
single events, simple rules without exceptions and individual occurrence
editing retain their own paths. Date moves, changes of time zone, changes
to a rule with exceptions and all-day conversions are outside this shared
example and remain limitations in the comparison.

Keep escaped UID values in their original wire form when comparing the
master with exceptions. An alarm nested in the event can have its own UID
and absolute trigger. Neither belongs to the series identity.

For a series with a private time zone, a metadata edit can preserve a
local interval whose two times use the same zone. Require unchanged,
unique start and end properties, valid local timestamps in increasing
order and an unchanged recurrence rule. Do not assign an offset or use
the device time zone in place of the private one.
