# Identifying a signed part on Android

The [shared examples](../contracts/mail-signatures.json) distinguish the
author in From from the mailbox on a signing key. A successful check of
an inline OpenPGP message applies to the text shown in its separate
dialog. Another MIME part, an attachment and the visible outer mail
headers have no such guarantee. Identify the signing fingerprint,
compare only valid user IDs of the certificate used for verification and
show a warning when the single author address is different or unknown.
A matching address still requires an independent fingerprint check.
Never infer ownership from a display name, an unrelated Sender, a
Reply-To header or an address on another key.

For S/MIME the Android reader handles opaque signatures on plain text.
Keep the existing signature, email address, key usage and system chain
checks. Name the issuing authority only after those checks succeed.
Android does not currently have the Linux local revocation lists. Make
that limitation visible where a user imports, protects or reads a
message. Do not present an unqualified trusted result. Show the unsigned
outer subject, date and recipient warning separately from the checked
content. Decryption without a signature does not establish an author.

The [originator fields](https://www.rfc-editor.org/rfc/rfc5322.html#section-3.6.2)
can name several authors. The app requires one unambiguous From mailbox
for this comparison. [S/MIME certificate handling](https://www.rfc-editor.org/rfc/rfc8550.html#section-3)
describes the address check. [OpenPGP user IDs](https://www.rfc-editor.org/rfc/rfc9580.html#section-5.11)
can include a name or email address. Use the existing library for
validating keys and signatures. Keep addresses, key material, passphrases
and message content out of logs. No new permission, key lookup, trust
anchor, remote image or network request is needed for display.

## Checks

Use the existing Linux mail journeys and a disposable Android 10 device
with a local TLS IMAP account. Read one signed example and one with a
different author. Verify the raw message and read flag on the server.
Keep the real app's trust store unchanged. A host test with an ephemeral
local issuer covers the successful S/MIME case. The handset must never
accept that issuer by default.
