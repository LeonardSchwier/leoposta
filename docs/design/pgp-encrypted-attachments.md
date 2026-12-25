# Encrypted attachments (`encrypted.asc`, `.gpg`, `.pgp`)

Agreed with the owner in chat on 2026-12-02: handle both cases below.

## Problem

Leoposta decrypts a mail only when it is RFC 3156 PGP/MIME (`multipart/encrypted`,
or a mangled form that keeps the `application/pgp-encrypted` control part) or has an
armored block in the text body (`findPgpPayload`, `server/lib/pgp.js`). An OpenPGP
message that arrives as an ordinary attachment is not decrypted:

- **Case A, a wrapper mail.** `multipart/mixed` with an empty (or boilerplate) text
  part and one attachment `encrypted.asc` that holds the PGP/MIME entity. This happens
  when a list server or gateway rewrites `multipart/encrypted` and drops the control
  part, and when a client sends the encrypted part without it. The user sees an empty
  mail with an `encrypted.asc` file.
- **Case B, an encrypted file.** A normal mail with a file that someone encrypted on
  its own (`gpg -e report.pdf` → `report.pdf.gpg`, or `--armor` → `report.pdf.asc`).
  A click only downloads the ciphertext.

## Behaviour

### Case A: the mail opens decrypted

`findPgpPayload` gets one more rule, which runs after the existing ones: if exactly one
attachment is named `encrypted.asc` and holds an armored `PGP MESSAGE`, and the outer
text is blank or a short PGP notice (no more than 300 characters, mentions PGP), that
attachment is the payload: `{ armored, mime: undefined, hide: [index] }`. When the
plaintext is a MIME entity, `looksLikeMime` parses it. Otherwise it is shown as text.
The encrypted file is hidden, and the decrypted body, attachments (`pgp-<n>`), banner,
lock and unlock work as for any PGP mail. If the outer text is real content, the mail
is left alone and the file is handled as in case B. This way no outer text is lost.

### Case B: click → decrypt → preview

- The server marks an attachment `encrypted: true` when its bytes are an OpenPGP
  encrypted message. That is an armored `-----BEGIN PGP MESSAGE-----` at the start
  (after whitespace), or binary OpenPGP whose first packet is a PKESK (tag 1) or SKESK
  (tag 3) and whose name ends in `.gpg`/`.pgp`/`.asc`. A detached `signature.asc` or a
  public key `.asc` is not marked. This also applies to attachments inside a decrypted
  PGP mail (`pgp-<n>`).
- New route `GET /api/message/:id/attachment/:attachmentId/decrypted?folder=F`. It
  decrypts with the key of the message's account (the same key that decrypts that
  account's mail), in binary, and peels nested layers like `processPgp` (at most 5
  layers, 32 MiB plaintext cap). Answers:
  - `200`: the plaintext bytes. `Content-Type` comes from, in order: the extension of
    the name without `.asc/.gpg/.pgp`, the extension of the literal-packet file name,
    magic bytes (PDF, PNG, JPEG, GIF, WebP), valid UTF-8 → `text/plain; charset=utf-8`,
    otherwise `application/octet-stream`. A MIME entity (an `encrypted.asc` from
    PGP/MIME) is answered with its text as `text/plain; charset=utf-8`.
    `Content-Disposition` carries the decrypted name. The hardening headers are the
    same as on the download route.
  - `423 { error: 'pgp_locked' }`: the key is protected and locked.
  - `409 { error: 'pgp_no_key' }`: the account has no private key.
  - `422 { error: 'pgp_decrypt_failed' }`: the file is not encrypted to this key, or it
    is damaged.
  - `400 { error: 'not_encrypted' }`: the attachment is not an encrypted file.
  - `404`: the same codes as the download route.
- Client: an `encrypted` attachment shows 🔐 and the title "Decrypt and preview …". A
  click opens the preview modal and fetches the decrypted route:
  - PDF, image or text: shown as today. The name is the stripped name plus an extension
    taken from the `Content-Type` when the stripped name has none (the client only
    reads the safelisted `Content-Type`; no CORS change).
  - Another type: "No preview for this file type", plus the download button.
  - The modal's Download button saves the **decrypted** bytes under the decrypted name.
    The ⬇ button in the list still saves the original (encrypted) file.
  - `pgp_locked`: the modal asks for the passphrase (the same `pgpUnlock` as the
    banner), then retries. A wrong passphrase shows the server's message.
  - `pgp_no_key` / `pgp_decrypt_failed`: an explanation in the modal.
  - A second click while one is loading does nothing. If the user switches to another
    message, the result for the earlier one is dropped.

### PDFs: PDF.js instead of an iframe (decided with the owner on 2026-12-02)

The real-stack test showed that the existing PDF preview `<iframe>` is blocked by the
app's CSP (`frame-src 'none'`, in `server/lib/csp.js` and `tauri.conf.json`). Also,
WebKitGTK has no built-in PDF viewer. PDFs, plain and decrypted, are now drawn on
canvases by PDF.js (`pdfjs-dist`, `src/lib/pdfRender.ts`, `src/components/PdfPreview.svelte`):

- loaded only when a PDF is opened (its own chunk). The worker is a file of the app
  (`worker-src 'self'`). `useWasm: false` (the CSP has no `wasm-unsafe-eval`). PDF.js 6
  has no `eval`.
- no annotation layer, no scripting, no XFA: nothing in the PDF runs, and no link
  inside it is clickable.
- at most 50 pages, each canvas no larger than 16 Mpx. A longer PDF says so and can
  be downloaded.
- the CSP is unchanged.

### Signature and inner attachments (added 2026-12-02)

- `GET …/decrypted/info` answers `{ filename, contentType, size, signed, verified, signer,
  parts }` with the same error codes as the bytes route. The preview asks for it first,
  then fetches the bytes.
- The header of the preview shows the signature of the file: "✓ signature verified",
  "✕ signature invalid", "signed (not verified, unknown key)", or, when the key is not one
  of the sender, "Signed by <address>, not by the sender" (`signerAddresses`). It checks against the same keys as
  for mail: the keyring and the accounts' own keys.
- When the file is a MIME message (an `encrypted.asc` next to a real text), its
  attachments are listed under the text. `GET …/decrypted?part=<n>` downloads one of
  them decrypted. A failed download is shown next to the list, and the text stays.

## Not possible by design

- Decrypting offline. The private keys live only on the server, never in the browser,
  so offline the preview shows the network error.
