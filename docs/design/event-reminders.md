# Event reminders

## Behaviour

- The event editor has a **Reminder** list: none, at the start, or a time before it. All-day events offer 09:00 on the day or before.
- The reminder is stored in the event as a `VALARM` with action `DISPLAY`, so other calendar programs see it.
- Alarms set elsewhere are kept. Choosing another entry replaces the display and audio alarms; mail alarms stay.
- While Leoposta is open, a due reminder shows as a card with **Dismiss** and, with permission, as a system notification. Each is shown once.
- A reminder that came due while Leoposta was closed shows at the next start, unless the event is over or the time is more than a day ago.

## Limits

Events are read again every ten minutes and after a change in Leoposta. Alarm repeats (`REPEAT`) are not used. Nothing runs while Leoposta is closed.
