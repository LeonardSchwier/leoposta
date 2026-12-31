# Formatted replies from the native editor

## Common result

When someone replies to a formatted mail, the delivered answer goes above the original. The quotation can contain supported emphasis, visible HTTPS links, lists and a nested quote. Images, external CSS, scripts and embedded content must stay out of both alternatives. The plain part includes link destinations, list markers and quote depth. Reply headers point to the original message. A reply arrives once, without silently addressing other people.

The [same example](../contracts/formatted-reply.json) drives the existing Linux mail test, the Android host cases and the Android delivery journey. The first plain and HTML alternatives deliberately differ. Source HTML must never be copied into an outgoing message. Linux already offers an editable formatted quote. Android keeps the current plain reply and offers an explicit choice while the generated quotation is untouched. The extra step, native markup editor and supported subset remain documented differences. Forwarding and replies to protected content keep their existing behavior.

## Android boundaries

Only a single eligible HTML body or sibling plain and HTML representations of the same multipart/alternative can be substituted. Keep the existing plain reply when content parts are ambiguous, the message has an unsupported wrapper or a preformatted block would lose layout. Count the entire incoming tree, including table sections and empty rows, before traversal for conversion.

Use the parsed message already held by the reader. Bind the option to the account, original message and new draft. Show it only while the matching reply is untouched and ready for editing. A background conversion of a stale original cannot change the active draft. Do not fetch any external content. Do not write the original HTML or a second version of the draft to disk. When chosen, the converted Markdown and existing formatting flag fit the ordinary encrypted draft, outbox and thread handling. A restored draft does not regain a new option from the current reader.

Use the same bounded conversion and link checks as the native formatted editor. Cap the source, output, node count and nesting, including nested quotes. Unsupported structures or an oversized reply leave the plain version available. Only generated tags can reach the HTML alternative. The plain alternative keeps ordinary typed Markdown source and converts supported quotation lines into readable quoted text. Literal text from a paste must remain literal.

## Evidence

Run the Linux and Android cases on real local IMAP and SMTP servers. In the native editor verify the original plain reply, the offered conversion, a deliberate action, editing above the quote and explicit sending. Compare the recipient and Sent copies and reject duplicates, missing thread links, embedded images or unexpected external content. Exercise actual formatting controls on the answer and check the delivered result. No system clipboard content is needed for this proof.
