# Snooze

## Behaviour

- "Snooze" on an open message offers: later today (in 3 hours), tomorrow 8:00, next Monday 8:00, or a chosen date and time.
- The message moves to the folder "Snoozed", which is created if it is missing. It stays visible there.
- At the chosen time it goes back to the folder it came from, unread. If that folder is gone, it goes to the inbox.
- A message opened in "Snoozed" shows the time and "Wake Now". Snoozing it again changes the time.
- Waking happens while Leoposta runs. What is overdue is woken at the next start.
- Snooze needs the mail server. It is not queued offline.

## No loss

- The record is saved before the move and kept when the move reports a failure, because a dropped connection can hide a move that happened. A record without a message in "Snoozed" is dropped at its time.
- A wake that fails keeps the record. A refusing server is tried 5 times, then only "Wake Now" tries again. This bounds copies on a server without MOVE. An unreachable server is tried again every 5 minutes.
- One record moves one message.
- A message without a Message-ID cannot be snoozed, because it could not be found again.
- If the user moves a snoozed message elsewhere, its record is dropped and the message is left alone.
- A woken message is not run through the mail rules for 30 days.
- Records of a removed account stay for 30 days past their time, so adding the account again brings them back.
