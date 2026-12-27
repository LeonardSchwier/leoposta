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
- One record moves one message. See "Which copy a record wakes".
- A message without a Message-ID cannot be snoozed, because it could not be found again.
- If the user moves a snoozed message elsewhere, its record is dropped at its time and the message is left alone.
- A woken message is not run through the mail rules for 30 days.
- Records of a removed account stay for 30 days past their time, so adding the account again brings them back.

## Which copy a record wakes

Copies with the same Message-ID can be in "Snoozed" together. The automatic wake, "Wake Now", the time shown on a message and a new time all use one rule:

1. A record takes the copy with its stored UID, while the UIDVALIDITY of the folder is unchanged.
2. The other records take the other copies: the record with the earliest time takes the lowest UID. A record that is not tried automatically any more (5 refusals) comes last. This applies to older records, to servers that report no destination UID, after a change of UIDVALIDITY, and to a copy that the user moved out and back.

The result: a record wakes one copy at most, and never the copy that another record holds. If there are fewer copies than records that have no stored copy, the earliest of them get the copies, so a record that lost its copy cannot keep a copy in "Snoozed" longer than another record would. No copy stays in "Snoozed" after the times of all records for its Message-ID have passed, unless the server refused to move it 5 times. A copy never wakes before the earliest time of the records that can mean it. If identical copies cannot be told apart, which copy gets which of their times is a fixed guess, and a new time for one of them stores the guess for all of them. It can thus wake a copy at the time of a record whose own copy the user took out.

A copy that has no record (put there by hand) stays, unless a record lost its own copy and takes it by rule 2. Wakes of one account run one after the other, so two wakes at the same time cannot claim the same copy.

## A wake with a lost reply

Before the move, the record stores the UID and UIDVALIDITY of the copy that it moves. If the move fails and the copy is still there, this mark is removed. If the reply to the move is lost, the mark stays. A record whose marked copy is gone comes after all other records: it takes a copy only if one is left over, and it is done if none is left. So the next try does not move the copy of another record, and a marked copy that only got a new UID is still woken.

Limits: if the UIDVALIDITY of "Snoozed" changes between the two tries, the record cannot check, and rule 2 applies, so it can wake a second identical copy. A copy that has no record can be woken by a record whose reply was lost. On a server without MOVE, a lost or refused delete leaves a second copy in the target folder.
