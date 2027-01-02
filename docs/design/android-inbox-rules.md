# Android inbox rules

Use the [mail feature inventory](../features.md) and Linux [rule evaluator](../../server/lib/rules.js) as the reference. The account and its INBOX are the boundary. An action changes mail on the server. No local replay is allowed for an uncertain write.

## Scope of a match

Run the first enabled rule whose conditions all match. Each rule has one action. It moves to a selected non-INBOX folder of the current account, adds a star, or adds one IMAP keyword. Test these actions on both supported folder hierarchies. Keep a disabled rule in the list and allow moving a rule up. An empty set of conditions or an empty comparison text is invalid. The Android limit stays at 64 rules and 256 characters per comparison, with up to 20 comparisons per rule and 128 in total. Never truncate comparison text into a different rule.

The header comparisons support contains, does not contain, equals, differs, starts with and ends with. Compare strings in lower case as on Linux. Use the first mailbox from a single From header. Fetch it with the envelope. Neither a display name nor a separate Sender header can establish that mailbox. Combine To or Cc addresses in header order separated by a semicolon and space. Skip malformed fields when their meaning is uncertain, including for a negative comparison. Treat the eligible folder as INBOX. Never run a Java regular expression supplied by the user. Message body matching and timed expressions still require separate work. Evaluating a header rule must neither load a message body nor mark the message read.

## Cursor

Before the first use of rules, the user confirms the current inbox as a baseline. No historical message is a candidate. The explicit start allows a fresh baseline after an unconfirmed action or a UIDVALIDITY change. The Android app keeps its existing conservative pause on either event. No cursor update is allowed while paused.

Keep advancing an established cursor when every rule is disabled or removed. A message included in a successful refresh with no enabled rules must stay untouched after the rules are re-enabled. Only use fresh INBOX headers of the same UIDVALIDITY. Never advance on an empty or cached listing. Do not fetch a second copy of the message list just to advance a disabled cursor. With enabled rules, retain the bounded batch of at most 100 messages and keep the high water mark behind anything still unprocessed. Persist the pending UID before each provider action and clear it only on a confirmed change. The existing conditional storage update protects against concurrent rule or cursor changes.

## Local settings

Keep the same encrypted account-bound file and Android Keystore key. Read existing five-element rule records as one literal contains condition. Write a rule with a condition array in a distinct format. Keep tabs intact. If an old comparison contains a control character which the current editor rejects, preserve that item in its original five-element form until it is edited. This allows other rules to keep working and preserves the previous cursor. A missing move destination prevents enabling a rule. The user can disable, edit or remove a rule whose destination disappeared. Reject invalid or unknown records as a whole. Preserve the cursor, pending UID, mailbox change and rule order. Do not export credentials, disclose rule text in logs, add a resolver or request new permissions. Signing a build and sharing the Android system contacts or calendars are outside this change.

## Evidence

Share synthetic messages, condition values and decisions between the Linux evaluator and Android. Include a display name that resembles a matching mailbox, a disabled first rule, two conditions which must both match, a lower-priority alternative, Cc, a dot in a literal, a disabled refresh and three different actions. Test the actual Linux UI on Dovecot and the new Android UI after authentication on an isolated Android 10 device. Inspect server flags and folder contents independently before and after each refresh. Include the cases in the [parity catalogue](../android-parity.json). Keep unsupported expressions, body matches and full lifecycle parity open.
