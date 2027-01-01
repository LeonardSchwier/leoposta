# Android CalDAV task editing

Follow the [Linux Tasks design](tasks.md) and [shared native design](android.md). Use the existing CalDAV connection, authenticated app, selected task list and conditional writes. People can edit an existing task, add a direct step, set an end-relative display reminder, mark a task complete and undo completion by reopening it. Closing one occurrence of a repeating task must never silently finish all future occurrences.

## Conditional edits

The address of an existing task and its strong ETag come from the selected list. A new task or step has its own random UID and a random child address. Create with If-None-Match star, edit with If-Match, use a single submission and refresh from the same list. Keep the editor open for rejected input. A conflict asks for a refresh. A successful parent write followed by a failed step update is a partial change. Explain that some steps need attention, refresh the list and do not replay the parent. Deleting a parent prompts with the visible number of direct steps and deletes it first. Do not start a child write after a parent conflict. Keep deeper, cyclic, ambiguous and orphaned rows visible without silently treating them as direct steps. Editing a step does not edit its parent. Keep relationship identifiers stable.

Use [iCalendar](https://www.rfc-editor.org/rfc/rfc5545.html) to represent tasks. Preserve unknown fields, time zones, UID, original property parameters and unedited alarms. Scope all changes to the task. Avoid changing a nested alarm description when changing the task's notes. Preserve unrelated relationships and alarms. When explicitly replacing a single supported end-relative DISPLAY reminder, use a non-positive trigger in whole minutes. Keep advanced alarms unchanged. Represent simple reminder offsets on the wire and in the editor. Do not claim OS task reminders until separately delivered. Record a UTC DTSTAMP and LAST-MODIFIED, increment SEQUENCE on edits, set STATUS, COMPLETED and PERCENT-COMPLETE together and remove stale completion fields on reopening. Handle malformed values, duplicate properties, unsupported rules and overflow visibly before submitting a request.

An imported task can have a COMPLETED timestamp and a contradictory status. Read that task as finished. Keep the original status and metadata on a notes-only edit. Send a status only when the checkbox or a direct completion action actually changes the user's choice.

While a write is in flight, the back action and collection tabs cannot interrupt it. Revoking the app grant must still prevent the next request. If a parent was accepted and a step was refused, or a request ended without a clear result, require a fresh listing and an explicit acknowledgement before the next change. Keep an opaque binding for the affected account and collection in the activity view model. It contains no task, password or raw address. The acknowledgement survives a change of view, an activity recreation or a lock within the same process. It does not survive process termination and never replays requests.

## Repeating tasks

Use DTSTART as the series origin, otherwise DUE. For a new repeat, insert a missing start from its due date. The Linux one-date editor stores equal start and due values for this case. Support that convention for compatibility. It differs from the later due time required by RFC 5545 section 3.8.2.3. Strict servers may refuse these one-date series. Preserve a positive start-to-due interval on import and reject a due time before the start. Support DAILY, WEEKLY, MONTHLY and YEARLY with INTERVAL, simple weekly BYDAY and bounded COUNT or UNTIL. Use local calendar arithmetic preserving the original time, TZID and date type. Skip impossible dates. In a supported time zone skip nonexistent wall times. Account for EXDATE in the remaining count. Preserve the distance between DTSTART and DUE, and move supported absolute alarm times by the same amount. Preserve a duration when the task has DTSTART and DURATION. Move the series to the next date and reopen completed direct steps. Finish only on an explicit end of the series. Refuse ambiguous, unsupported or unbounded work, including recurrence overrides, a conflicting date and duration, unknown zones during advancement, unsafe date overrides, multiple master tasks or an unknown trigger. Do not guess what to erase. A user can edit the notes on a task with unsupported recurrence without recalculating it.

## Shared evidence and limits

A common fixture drives the Linux task parser and editor and the Android wire tests. The real server and device journeys must check the actual stored task and direct steps after a save, completion, a change from another client and deletion. Check the original failure by attempting to complete a weekly task with more occurrences on the previous Android code. Check retention of data supplied by another client. Use a disposable task list, local TLS and no personal accounts. Existing selection and discovery stay in place. Offline DAV replay, several simultaneous lists, creation of a remote collection, reminder delivery, edited exceptions and complex recurrence require separate work. The app does not interact with DAVx⁵ storage or Android calendar and contact providers.

## Invalid reminders in the editor

The feedback for an invalid reminder belongs to the active editor. The
collection can show the same feedback behind it. Tests must verify the
visible dialog, the unchanged reminder on the server and the successful
correction in that same editor.
