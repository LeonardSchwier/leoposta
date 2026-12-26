# S/MIME

## Behaviour

- Settings > Accounts > "S/MIME certificates" imports a PKCS#12 file per account: the password of the file, and a new passphrase for the stored key.
- Compose offers S/MIME next to OpenPGP when the account has a certificate. It is chosen by itself when no OpenPGP key is set up, and for an answer to a decrypted S/MIME mail. One mail uses one of the two.
- Reading decrypts and verifies. A locked key is unlocked in the message; the unlock lasts 15 minutes after the last time the key signed or decrypted. Showing the state does not extend it.
- The certificate of a sender is learned when their signed mail is verified. Encrypting needs a learned certificate for every recipient.
- A root certificate can be added after its SHA-256 fingerprint was confirmed. The server compares the confirmed fingerprint with the file.
- When the sender of a verified mail uses another certificate than the one Leoposta knew, the message says so and names the old issuer. The new one is used for encryption, like after a renewal. Preferences marks it too.

## Library

`pkijs` with its peer `asn1js` (both BSD-3-Clause, PeculiarVentures, maintained) for CMS, X.509 and PKCS#12. The cryptography is WebCrypto and `node:crypto`. `node-forge` was not chosen: it has no CMS for elliptic curve keys. `node:crypto` alone has no CMS.

An own pkijs engine passes two old algorithms to `node:crypto`: RSA PKCS#1 v1.5 key transport, which most S/MIME programs use, and 3DES, for reading only.

pkijs treats a missing `ukm` field of a key agreement as an empty one and then derives another key than OpenSSL. `useOnly` in `cms.js` sets the field to `false`, which leaves it out. A test opens such a mail made by OpenSSL.

## When a signature is "verified"

All of these must hold. Otherwise the message says "not verified" with the reason, or "invalid".

1. Exactly one signer. The content type and the digest are each signed once. The digest is SHA-256, SHA-384 or SHA-512, and the signature is correct for the shown bytes.
2. The certificate allows signing mail (key usage, extended key usage), is no authority, and has an RSA key of 2048 to 8192 bits or a P-256, P-384 or P-521 key.
3. A chain of at most 6 certificates leads to a trusted root. Each link is checked for its signature, dates, CA flag, path length, key usage, a SHA-2 signature algorithm, name constraints and unknown critical extensions. pkijs checks the same path again. Constraints on the trusted root count too. A certificate in the path, the root included, is refused when an extension Leoposta relies on, or any critical one, cannot be read. If any certificate above has name constraints, the sender's certificate must hold exactly one address, in the alternative names, and it must be readable.
4. An address in a certificate counts only if it is plain ASCII with one `@` and a strict host name. A From address with an international domain is compared in its ASCII form; characters that only fold to ASCII letters are refused. The certificate names the address of the From header. The mail has one From header with one address, and it is the address that is shown.
5. The signature is inside the encryption, if the mail is encrypted. A signature around the ciphertext could be added by anyone.

The dates are compared with today, not with the time the mail claims, because that time comes from the sender. So an old mail stops being verified when the certificate expires.

## What is not checked

- **Revocation** (CRL, OCSP). It would need network requests that tell others which mail is read. The message says so next to every verified signature.
- The built-in roots are the Mozilla list for web servers that Node.js ships. Leoposta does not know which of them Mozilla trusts for mail.
- The subject, date and recipients. They are neither signed nor encrypted.

## Sending

- Signing: `multipart/signed` with SHA-256. Encrypting: AES-256-CBC, with RSA PKCS#1 v1.5 or ECDH and AES-256 key wrap. This is what S/MIME 3.2 and 4.0 programs can read. With both, the signed mail is encrypted.
- Mail is also encrypted to the own certificate, so the copy in Sent stays readable.
- Each Bcc recipient gets a separate ciphertext. The others cannot see them in the list of recipients.
- Any problem stops the mail before it is sent: a missing or expired certificate, a locked key, an alias as sender, a planned send time.

## Unauthenticated encryption

AES-CBC does not show that a ciphertext was changed (EFAIL). A decrypted mail without a verified signature is labelled, and its remote images cannot be loaded.

## Hostile input

CMS, certificates, PKCS#12 and their cryptography are handled in one worker thread, one job at a time. The MIME parts of a mail are parsed in the server, as for every mail. Limits: 20 seconds, a 512 MB JavaScript heap in the worker, 48 MB of input, 64 waiting jobs, a nesting of 40, 60,000 ASN.1 nodes, 5 S/MIME layers, 20 certificates in a signature, 2 million PBKDF2 rounds in an imported file. The depth and node limits are for the outer structure; inside a decrypted PKCS#12 file the defaults of `asn1js` apply (depth 100, 10,000 nodes, 16 MB). The heap limit does not count the memory of binary buffers; the input size bounds what is put into them, not their exact total. A job over the time or heap limit ends the worker, and the next job starts a new one. The other limits refuse only the job. Errors come back as codes without details.

## Storage

- `smime-keys/<account id>.json` (0600, directory 0700): certificate, chain and the private key as PKCS#8 with PBES2 (PBKDF2-HMAC-SHA-256, 600,000 rounds, AES-256-CBC). Removed with the account.
- `smime-recipients.json`: at most 3 certificates per address. `smime-authorities.json`: added roots.
- The unlocked key is only in memory, of the server and of the worker while it uses it. No route returns a key. The settings export and the offline copy hold none; the offline copy keeps the mail encrypted, as the server sent it.

## Not supported

- PKCS#12 files with the old RC2 or 3DES encryption. The message says to export again with AES-256.
- Reading AES-GCM mail (AuthEnvelopedData), compressed data, and several signers.
- Ed25519, Ed448 and RSA-PSS keys.
- A `smime.p7m` inside another mail part; it stays an attachment.
- Learning a separate encryption certificate that a signed mail carries.
- The invitation card for a calendar part inside an opaque-signed or encrypted S/MIME mail.
- Node.js built against an OpenSSL without implicit rejection refuses RSA PKCS#1 v1.5 decryption. Such mail is reported as not supported.
