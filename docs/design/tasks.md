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
  deletes its direct steps after a question.
- **Repeats**: never, daily, weekly, monthly, yearly, every N. Other rules are
  shown as "As set elsewhere" and kept. Completing a repeating task moves `DUE`
  (and `DTSTART`) to the next date of the rule, counts `COUNT` down and reopens
  its done steps. After the last date the task is done. A rule that cannot be
  calculated (for example hourly) is not completed; the app says so.
- **Reminders**: a `VALARM` with `TRIGGER;RELATED=END` (relative to the due
  date), shown by the same banner and notification as event reminders. A task
  reminder stays due for a day, also after the due time.

A collection that holds only `VTODO` is no longer listed as a calendar.

## Writing

The client patches the stored iCalendar text: only the properties the user
changed are replaced, plus `DTSTAMP`, `LAST-MODIFIED` and `SEQUENCE`. Unknown
properties, other alarms and time zones stay. A changed due time keeps the
`TZID` it had.

Every change is conditional: `If-Match` with the `ETag` that was read,
`If-None-Match: *` for a new task. A mismatch answers `409` and the list is
read again. Every request names the account the view was opened for.

## Offline

Task lists are copied like calendars (only their `VTODO` objects). Offline
changes go through the DAV queue; a change that meets another server version on
replay is kept as a separate copy. Deleting something that still waits to be
sent drops the waiting change. Creating a list needs the server.

## Limits

500 000 characters per task and 5 000 tasks per list are read; more are counted
and reported in the view. Overrides of single occurrences (`RECURRENCE-ID`)
written by other apps are left untouched and not shown.
