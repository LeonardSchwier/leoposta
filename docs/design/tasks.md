# Tasks (CalDAV VTODO)

## Scope

A Tasks view next to Calendar and Contacts, for the active account.

- **Lists**: the CalDAV collections whose `supported-calendar-component-set`
  names `VTODO`. A new list can be created. Renaming and deleting lists is left
  to the server's own tools and is not shown.
- **Tasks**: title, due date with optional time, notes, done. Open tasks are
  sorted by due date; done and cancelled ones are under "Completed".
- **Steps**: subtasks as in other CalDAV apps, one `VTODO` each with
  `RELATED-TO;RELTYPE=PARENT`. One level is shown indented; deeper or orphaned
  ones appear as tasks of their own, so nothing is hidden. Deleting a task
  deletes it and then its direct steps, after a question. If the task cannot be
  deleted, the steps stay.
- **Repeats**: never, daily, weekly, monthly, yearly, every N. Other rules are
  shown as "As set elsewhere" and kept. A task made to repeat here gets
  `DTSTART` (the due date) if it has none.
- **Completing a repeating task**: the series starts at `DTSTART` when there is
  one, else at `DUE`. `DTSTART` moves to the next date, `DUE` keeps its distance
  to it, absolute alarms move by the same amount, `COUNT` becomes what is left,
  done steps reopen, and changed dates (`RECURRENCE-ID`) that are passed are
  removed. A date that another app completed or cancelled is skipped. The task
  is done only when `COUNT` or `UNTIL` ends the series, or it has no date at all.
- **What is refused**: the app says it cannot calculate the repeat, and changes
  nothing, for any rule part it does not calculate (for example `BYHOUR`,
  `BYYEARDAY`, `BYWEEKNO`, `BYDAY` on a daily rule, a `WKST` that changes the
  weeks), for `RDATE`, for a next date that another app changed
  (`RECURRENCE-ID` still open, or with `RANGE`), when no date is found, or when
  the time budget for reading the list runs out.
- **Reminders**: a `VALARM` with `TRIGGER;RELATED=END` (relative to the due
  date), shown by the same banner and notification as event reminders. A task
  reminder stays due for a day, also after the due time.

A collection that holds only `VTODO` is no longer listed as a calendar.

## Writing

The client patches the stored iCalendar text: only the properties the user
changed are replaced, plus `DTSTAMP`, `LAST-MODIFIED` and `SEQUENCE`. Unknown
properties, other alarms and time zones stay. A changed due time keeps the
`TZID` it had, also one the app does not know (the time is then taken as local).

Every change is conditional: `If-Match` with the `ETag` that was read,
`If-None-Match: *` for a new task. A mismatch answers `409` and the list is
read again. Every request names the account the view was opened for.

## Offline

Task lists are copied like calendars (only their `VTODO` objects). Offline
changes go through the DAV queue; a change that meets another server version on
replay is kept as a separate copy. These rules hold for events and contacts too:

- A delete that follows a queued change is sent with the `ETag` that change got.
- A queued create stays a create when it is edited. If it had already reached
  the server, the edit is applied to it.
- A create that is deleted again is still deleted on the server if it had
  reached it; another object at that address is never deleted.

The delete of a step waits for the delete of its task and is dropped if that
fails. Creating a list needs the server.

## Limits

500 000 characters per task, 5 000 tasks per list and five seconds per list;
more are counted and reported in the view. Changes to single dates of a
repeating task (`RECURRENCE-ID`) written by other apps are not shown.
