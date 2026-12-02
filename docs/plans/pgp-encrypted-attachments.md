# Plan: encrypted attachments

Design: [`docs/design/pgp-encrypted-attachments.md`](../design/pgp-encrypted-attachments.md).
Branch: `feat/pgp-encrypted-attachments`. Baseline on 2026-12-02: typecheck 0 errors,
`npm test` 483/483, `npm run test:server` 525/525.

Every task is RED → GREEN: write the test, run it and see it fail, then write the code.

- [x] **1. Detection (server, pure).** `server/lib/attachments.js`: add
  `isEncryptedFile({ filename, content })` and set `encrypted: true` in `listAttachments`.
  Test: `server/lib/attachments.test.js`: armored message → true; binary PKESK
  `.gpg` → true; `signature.asc`, public key `.asc`, the "Version: 1" control part,
  a PDF → false.
  Verify: `node --test server/lib/attachments.test.js`.
- [x] **2. Decrypt a file (server).** `server/lib/pgp.js`: add `decryptFile(content, acct)`
  → `{ decrypted, data, filename }` or `{ decrypted: false, error }`, and
  `decryptedFileInfo(name, literalName, data)` → `{ filename, contentType, data }`.
  `processPgp` marks `encrypted` on decrypted attachments.
  Test: `server/pgpfiles.test.js`: armored and binary, locked / no key / wrong key,
  a PDF keeps its exact bytes, a MIME entity becomes text.
  Verify: `node --test server/pgpfiles.test.js`.
- [x] **3. Case A (server).** `findPgpPayload`: the `encrypted.asc` wrapper rule.
  Test in `server/pgpfiles.test.js`: a wrapper with an empty body decrypts, `hide` has
  its index; a wrapper with a real outer text is not taken.
- [x] **4. Route (server).** `server/routes/mail.js`:
  `GET /message/:id/attachment/:attachmentId/decrypted`, sharing the attachment lookup
  with the download route. Test in `server/pgpfiles.test.js` with the fake ImapFlow
  client: 200 bytes and headers, 423, 409, 422, 400, 404, and a `pgp-<n>` id.
  Verify: `npm run test:server`.
- [x] **5. Client lib.** `src/lib/attachments.ts`: `decryptedFilename(name, contentType)`;
  `src/lib/attachmentDownload.ts`: `decryptedAttachmentPath`; `src/api/index.ts`:
  `MailAPI.decryptedAttachment`; `Attachment.encrypted?: boolean`;
  `src/lib/encryptedAttachment.ts`: `fetchDecryptedAttachment`. Unit tests in
  `src/__tests__/encryptedAttachment.test.ts`.
- [x] **6. MessageView.** Preview of an encrypted attachment: decrypt, show, unlock in the
  modal, errors, download decrypted bytes, double click and message-switch guards.
  Component test `src/__tests__/encryptedAttachmentView.test.ts`.
- [x] **7. E2E (real stack).** `tests/e2e-real/pgp-attachments.spec.ts`: case A wrapper
  opens decrypted; case B `.pdf.gpg` (binary) and `.txt.asc` (armored): locked → unlock
  in the modal → preview shows the plaintext → the downloaded decrypted bytes equal the
  original. Verify: `npm run test:e2e:real`.
- [x] **7b. PDF.js (added after the CSP finding, agreed with the owner).**
  `src/lib/pdfRender.ts`, `src/components/PdfPreview.svelte`, MessageView uses it for
  plain and decrypted PDFs; component test with the renderer mocked; e2e checks canvas
  pixels; `tests/desktop/webkit-smoke.py --open-pdf` checks the same in WebKitGTK.
- [x] **7c. Signature + inner attachments.** `GET …/decrypted/info`, `?part=<n>`;
  `fetchDecryptedInfo`; signature chip and part list in the preview. Tests in
  `server/pgpfiles.test.js`, `src/__tests__/encryptedAttachment*.test.ts`, e2e journey
  "an encrypted.asc next to a real text stays a file".
- [x] **7d. Fix the e2e failures from commit 54e965b.** Double click / key repeat
  guard (`destructiveRepeat.test.ts`), gone message selects nothing (`store.test.ts`),
  tests updated to the requested walk/preview behaviour, exact calendar locators.
- [x] **8. Gate + docs.** typecheck, `npm test`, `npm run test:server`,
  `npm run test:e2e:real`, desktop smoke (WebKitGTK draws the plain and the decrypted PDF).
  Update `ROADMAP.md`.
