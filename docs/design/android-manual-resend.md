# A deliberate second submission of the same message

When a provider accepts a message but its final acknowledgment goes
missing, Leoposta cannot know whether it was delivered. Retain the
existing block on sending, including after process death. The reader
of the warning can mark delivery complete, leave the draft blocked or
confirm that they have checked the result. That confirmation only
unlocks the form. It must take a separate Send action to submit again.

For the identical, reviewed message, preserve the outbound Message-ID
across the original SMTP submission, a restart, the explicit second
submission and its Sent copy. As on Linux, this can help another system
recognize a repeated message. It cannot guarantee deduplication. Use a
fresh random UUID unrelated to the account, device or message contents.
Do not place the original message's reply identifiers into this field.

Store the random identifier and the sender used at submission inside
the existing authenticated encrypted account draft before contacting
SMTP. Match all message fields and every attachment before continuing a
previous attempt. A changed draft or resolved From starts a new message.
Moving the same draft to the delayed outbox or undoing it preserves the
association. Keep older stored drafts readable and blocked if uncertain.
Never infer a previous outbound identifier from a recipient or parent.
Never retry an uncertain submission automatically.

Verify on disposable local mailboxes with the same missing-receipt
contract as the Linux composer. Use Dovecot and a test SMTP server
that stores the first message and closes before returning the final
acknowledgment. Check actual envelopes, message identifiers, content
and Sent copies. The original finish-as-sent path still needs its own
test.

The distinction between an original message and a new version follows
[RFC 5322 section 3.6.4](https://www.rfc-editor.org/rfc/rfc5322.html#section-3.6.4).
Use the JavaMail [MimeMessage header hook](https://javaee.github.io/javamail/docs/api/javax/mail/internet/MimeMessage.html#updateMessageID--)
so saving the message preserves the selected outbound identifier.

A stored reply retains the parent headers captured when the message
was opened. A missing parent Message-ID stays empty. Looking up the
original mailbox UID later could link the outgoing message to a
different letter after a mailbox generation change. The queue and
the editor send from the same prepared draft.
