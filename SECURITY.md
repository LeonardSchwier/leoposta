# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub's "Report a vulnerability"
button on the Security tab of this repository. Do not open a public issue for
a security problem. Include steps to reproduce and the affected commit.

## Threat model

Leoposta is a mail client. Mail is written by strangers, so everything in it is
untrusted: HTML, links, attachments, headers, calendar invitations and addresses.
The backend holds the account passwords and listens on the local machine only.
Three boundaries matter:

1. **Mail content to the user's machine** (HTML rendering, links, attachments, invitations).
2. **The local API** (who may talk to the backend, and from which web page).
3. **Secrets at rest** (account passwords, PGP keys, the offline copy).

Out of scope: an attacker who already controls the user account on the computer
(they can read the data directory), and bugs in the platform (WebKitGTK, the
browser, Node.js, the operating system). Those are handled by updates, see
[Dependency audit status](#dependency-audit-status).

## What protects the user, and the test that proves it

### Hostile mail

| Protection | Where | Proven by |
|------------|-------|-----------|
| HTML is cleaned with an allow-list of tags, attributes and URL schemes (`http`, `https`, `mailto`, `tel`, `cid`). No scripts, forms, iframes, objects, `srcset`; inline styles with `url()`, `@import` or `expression()` are removed | [`sanitizeHtml.ts`](src/lib/sanitizeHtml.ts) (DOMPurify) | [`sanitizeHtml.test.ts`](src/__tests__/sanitizeHtml.test.ts), [`security-rendering.spec.ts`](tests/e2e-real/security-rendering.spec.ts) |
| Content-Security-Policy as a second layer: `script-src 'self'`, no frames, no objects, no `base`, no form posts | [`csp.js`](server/lib/csp.js) (browser), [`tauri.conf.json`](src-tauri/tauri.conf.json) (desktop) | [`tauriConf.test.ts`](src/__tests__/tauriConf.test.ts), `security-rendering.spec.ts` |
| Remote images are blocked until the user allows them; known tracking pixels are removed (Privacy & Safety) | `sanitizeHtml.ts`, [`trackers.ts`](src/lib/trackers.ts) | [`privacy.spec.ts`](tests/e2e-real/privacy.spec.ts) |
| Links ask before leaving the app and show the real target; links open only as `http` or `https` in the desktop shell | [`LinkDialog.svelte`](src/components/LinkDialog.svelte), `external_link` in [`lib.rs`](src-tauri/src/lib.rs) | [`privacy-view.spec.ts`](tests/e2e-real/privacy-view.spec.ts), [`security-desktop.spec.ts`](tests/e2e-real/security-desktop.spec.ts); the `http`/`https` rule in `external_link` has no direct Rust test yet |
| `mailto:` links fill only To, Cc, Bcc, Subject and Body; at most 20 recipients, length limits, control characters removed. They never attach files or add headers | [`mailto.ts`](src/lib/mailto.ts) | [`mailto.test.ts`](src/__tests__/mailto.test.ts), [`security-mailto.spec.ts`](tests/e2e-real/security-mailto.spec.ts) |
| Saved attachments are never made executable (mode 0644). "Open" refuses files that run as a program (scripts, binaries, installers, desktop entries, macro documents) | [`downloads.rs`](src-tauri/src/downloads.rs) | Rust unit tests (`opens_a_program`), [`security-open-download.spec.ts`](tests/e2e-real/security-open-download.spec.ts) |
| The user chooses where an attachment goes (Save dialog, optionally remembered) | [`SaveDialog.svelte`](src/components/SaveDialog.svelte) | [`save-dialog.spec.ts`](tests/e2e-real/save-dialog.spec.ts) |
| Sender checks: SPF, DKIM and DMARC results of the receiving server are shown as a warning when they fail | [`authResults.js`](server/lib/authResults.js), [`authCheck.ts`](src/lib/authCheck.ts) | [`privacy-auth.spec.ts`](tests/e2e-real/privacy-auth.spec.ts) |
| "Simplified view" shows a message as plain text | [`safeView.ts`](src/lib/safeView.ts) | [`privacy-view.spec.ts`](tests/e2e-real/privacy-view.spec.ts) |
| Invitations are parsed in linear time, with size limits; the organizer address must be one plain address; the reply title is one line | [`invitation.js`](server/lib/invitation.js) | [`invitation.test.js`](server/lib/invitation.test.js), [`invitations.spec.ts`](tests/e2e-real/invitations.spec.ts) |
| "Look Up Server Settings" sends only the domain of the address, and only when pressed. It offers only TLS or STARTTLS servers, follows no redirect, never fetches a host the address chooses, and names servers outside the domain | [`autoconfig.js`](server/lib/autoconfig.js), [`ServerLookup.svelte`](src/components/ServerLookup.svelte) | [`autoconfig.test.js`](server/lib/autoconfig.test.js), [`provider-settings.spec.ts`](tests/e2e-real/provider-settings.spec.ts) |
| Filter-rule regular expressions run with a time limit and a budget, so a pattern cannot freeze the server | [`safeRegex.js`](server/lib/safeRegex.js) | `rulesroute.test.js`, [`safeRegex.test.js`](server/lib/safeRegex.test.js) |
| Outgoing HTML is cleaned again on the server | [`sanitize.js`](server/lib/sanitize.js) | `sending.test.js` |

The message body is cleaned HTML shown in the app's own page, **not** in a
sandboxed iframe. The allow-list and the Content-Security-Policy are what keep
script out. This is the first place to look when reviewing a change to rendering.

### The local API

| Protection | Where | Proven by |
|------------|-------|-----------|
| The backend listens on `127.0.0.1` by default | `HOST` in [`index.js`](server/index.js) | `server.test.js` |
| Every `/api` route except `/api/health` needs the `x-leoposta-token` header or the session cookie; the comparison takes constant time | [`auth.js`](server/lib/auth.js) | [`security-api.spec.ts`](tests/e2e-real/security-api.spec.ts) (foreign `Host`, foreign origin, strict CSP), `security.test.js`, `cors.test.js` |
| The files the server hands out hold no token. A browser signs in once with a link; the token stands in the URL fragment, is exchanged for an `HttpOnly`, `SameSite=Strict` cookie and removed from the address | [`session.ts`](src/lib/session.ts), [`token.js`](server/lib/token.js), `auth.js` | [`sign-in.spec.ts`](tests/e2e-real/sign-in.spec.ts), `session.test.js`, `scripts/container-smoke.sh` |
| The cookie is refused for requests from another site or another port of the same host | `fromOwnPage` in `auth.js` | `session.test.js` |
| Requests must carry an allowed `Host` header (protects against DNS rebinding) and an allowed `Origin` (CORS) | [`hostcheck.js`](server/lib/hostcheck.js), `cors` in `index.js` | `cors.test.js`, `security.test.js` |
| The desktop app receives its token from the shell at start; it is not in the built files | `src-tauri/` | `tests/desktop/run-desktop-smoke.sh` (WebKitGTK), `sign-in.spec.ts` |
| The desktop shell exposes only a short list of commands to the page (`window_action`, `save_download`, `open_download`, `pick_folder`, `relaunch`, `set_spellcheck`, `notify`) | `window_capability()` in `lib.rs`, `src-tauri/build.rs` | a Rust test pins the list |
| The whole API limits the request rate per client address (socket address, never `x-forwarded-for`): 20 requests a minute with a missing or wrong token, 3000 a minute with the right token; `GET /api/idle`, `GET /api/new-mail/stream` and `GET /api/offline/status` are not counted. Over the limit: `429`, `Retry-After`, JSON error | [`apiRateLimit.js`](server/lib/apiRateLimit.js) | `apiRateLimit.test.js`, `tests/e2e-real/rate-limit.spec.ts` |
| Account, PGP-unlock and S/MIME-unlock routes limit attempts (5 wrong passphrases lock the route for a minute) | [`throttle.js`](server/lib/throttle.js), `routes/pgp.js`, `routes/account.js` | `accounts.ratelimit.test.js`, `server.test.js` (`too_many_attempts`), `smime.test.js` |
| The set of routes is pinned, so a new route cannot appear unnoticed | [`routes.snapshot.json`](server/routes.snapshot.json) | `routes.snapshot.test.js` |

### OpenPGP

| Protection | Where | Proven by |
|------------|-------|-----------|
| Text, HTML, attachments and invitation shown with a signature come only from the signed or encrypted bytes; the rest is shown apart and labelled | [`pgp.js`](server/lib/pgp.js), [`messageView.js`](server/lib/messageView.js) | `pgpbinding.test.js`, `pgpMessageView.test.ts`, `tests/e2e-real/pgp.spec.ts` |
| "Signature verified" needs a key with a self-certified user ID of the From address. Leoposta trusts every key you import; it does not check who owns it | `signatureStatus` in `pgp.js`, `signatureVerdict` in [`pgp.ts`](src/lib/pgp.ts) | `pgpbinding.test.js`, `gnupg.test.js`, `pgpMessageView.test.ts` |
| Decrypted text leaves unencrypted only after a question | [`decryptedQuote.ts`](src/lib/decryptedQuote.ts), `Compose.svelte` | `composeDecryptedReply.test.ts`, `tests/e2e-real/pgp.spec.ts` |
| Armored blocks are found in linear time | [`armor.js`](server/lib/armor.js) | `redos.test.js`, `npm run check:redos` |
| A key is published only after a question; only the public key is sent, to keys.openpgp.org alone, over https without redirects | [`keyPublish.js`](server/lib/keyPublish.js), [`routes/pgpPublish.js`](server/routes/pgpPublish.js), `PgpPublish.svelte` | `pgppublish.test.js`, `pgpPublishUi.test.ts`, `tests/e2e-real/pgp-publish.spec.ts` |
| A recovery file is the private key encrypted with a random 160 bit phrase that is shown once and not stored; restore replaces a key only after a question | [`keyRecovery.js`](server/lib/keyRecovery.js) | `pgppublish.test.js`, `pgpPublishUi.test.ts`, `tests/e2e-real/pgp-publish.spec.ts` |
| The PGP status is outside the area where mail HTML is drawn, and mail styles cannot use theme variables | `MessageView.svelte`, [`sanitizeHtml.ts`](src/lib/sanitizeHtml.ts) | `pgpMessageView.test.ts`, `sanitizeHtml.test.ts` |

The headers of a mail (subject, date, recipients) are not signed.

### S/MIME

| Protection | Where | Proven by |
|------------|-------|-----------|
| "Signature verified" needs all of: a valid SHA-2 signature over the shown bytes, one signer, a certificate for mail that is valid today, a chain to a trusted root, and the one From address in the certificate. Every other result names its reason | [`cms.js`](server/lib/smime/cms.js), [`certificates.js`](server/lib/smime/certificates.js), `smimeVerdict` in [`smime.ts`](src/lib/smime.ts) | `cms.test.js` (against OpenSSL), `smime.test.js`, `smimeVerdict.test.ts` |
| CMS, certificates and PKCS#12 files are parsed in a worker thread with limits for size, depth, node count, JavaScript heap and time (the heap limit does not count binary buffers); a job over the time or heap limit ends the worker, not the server. Only an error code comes back | [`jobs.js`](server/lib/smime/jobs.js) | `jobs.test.js`, `smime.test.js` |
| Mail that cannot be signed or encrypted as asked is not sent. Each Bcc recipient gets an own ciphertext | [`send.js`](server/lib/smime/send.js) | `smime.test.js`, `smimeUi.test.ts` |
| A certificate is learned only from a verified signature, and its chain is checked again before each use | [`read.js`](server/lib/smime/read.js) | `smime.test.js` |
| An address counts only when it is one plain ASCII address (one `@`, a strict host name). Under a certificate authority with name constraints, also when they are on the trusted root, the certificate must hold exactly one address, inside the allowed domains. A certificate with an unreadable extension that matters is refused | [`address.js`](server/lib/smime/address.js), `namesAreClear` in `certificates.js` | `address.test.js`, `cms.test.js` |
| Another certificate for a known address is named in the message and in the preferences | `certificateChange` in [`store.js`](server/lib/smime/store.js) | `smime.test.js`, `smimeUi.test.ts` |
| A root certificate is trusted only after its fingerprint was confirmed; the server compares the confirmed fingerprint with the file | [`SmimeSettings.svelte`](src/components/SmimeSettings.svelte), [`routes/smime.js`](server/routes/smime.js) | `smimeUi.test.ts`, `smime.test.js` |
| Decrypted S/MIME text without a verified signature cannot load remote images (S/MIME encryption with AES-CBC does not show changes, which the EFAIL attack uses) | `imagesStayBlocked` in `smime.ts` | `smimeUi.test.ts` |
| Sender verification, learning and recipient selection require a current signed revocation list for each issuing CA | [Local CRL checks](server/lib/smime/revocation.js) | `cms.test.js`, `smime.test.js`, `smime.spec.ts` |

Leoposta checks locally imported revocation lists and makes no network requests for S/MIME.
The [S/MIME guide](docs/design/smime.md#revocation-lists) covers updates and imported identities.
The built-in roots are the Mozilla list for web servers that ships with Node.js,
not a list made for mail. The subject and the other headers are neither encrypted nor signed.
An encrypted mail without a signature is labelled as such, because its text could have been
changed on the way. More limits: [design](docs/design/smime.md).

### Calendar

| Protection | Where | Proven by |
|------------|-------|-----------|
| A mail replaces or removes an event of another organizer, an event its sender does not organize, or a newer copy only after a question; the server refuses the change without the confirmation | `describeStored` in [`invitation.js`](server/lib/invitation.js), [`routes/invitation.js`](server/routes/invitation.js) | `invitation.test.js`, `tests/e2e-real/invitations.spec.ts` |
| A CalDAV/CardDAV server without TLS is saved only after a question, except on this computer; the account form keeps a warning | [`plainDav.ts`](src/lib/plainDav.ts), `Settings.svelte` | `plainDav.test.ts`, `settings.test.ts`, `tests/e2e-real/accounts.spec.ts` |

### Secrets at rest

- The data directory is created with mode 0700, files inside with 0600
  (see [README, Credentials](README.md#credentials)). Passwords can come from
  environment variables and are then never written.
- TLS is required for IMAP and SMTP to every host except the local machine
  (`mustStartTls` in [`imap.js`](server/lib/imap.js)).
- PGP private keys stay passphrase-protected; the passphrase is never stored and is
  kept in memory for 15 minutes after unlock.
- S/MIME private keys are stored encrypted with your passphrase (PKCS#8, PBKDF2 with
  600,000 rounds, AES-256); the password of the imported file and the passphrase are not stored.
- Drafts are stored on the mail server without encryption. Leoposta asks before it
  saves the text of a decrypted mail in one.
- Mail and calendar data kept for offline use is **not encrypted by Leoposta**. Use
  full-disk encryption. The files are mode 0600 in the 0700 data directory, and the status stream `GET /api/offline/events` needs the API token in the header like every other route. Details: `docs/design/offline-sync.md`.

## Reviews and scanners

- CI runs CodeQL, Semgrep, gitleaks, `npm audit`, `cargo audit` and a check that no
  personal data is committed ([security.yml](.github/workflows/security.yml),
  `scripts/check-pii.mjs`).
- Security reviews of the code are recorded in [docs/design](docs/design)
  (`review-*.md`). How to run one: [skills/security-review.md](skills/security-review.md).
- Open security work is in [ROADMAP.md](ROADMAP.md).

## Known limits

- A program that runs as your own user can read the token file and the mail passwords.
- Browsers do not separate cookies by port. A web server of another user on the same
  computer that you open under the same host name receives the session cookie with
  requests to its `/api` path. Do not open such pages in the browser you use for Leoposta.
- A flaw in WebKitGTK, the browser, PDF.js or a parser library can bypass the
  checks above. The answer is to update; the nightly update installs new versions
  after the test suite passes.
- In web and container mode the API token is part of the JavaScript the server
  delivers, and the server delivers it without a login. The token protects against
  other web pages. It does **not** protect against another user of the computer,
  or anyone else who can reach the port: they can load the app and read the token.
- The desktop app is not affected by this: it makes a random token at each start
  and does not put it in the served files. Its token does not protect against a
  program that runs as the same user and reads the token.

## Dependency audit status

`npm audit` is run before each release.

`npm audit --omit=dev` reports nothing (checked on 2026-12-25). The earlier
advisories in `domutils` are fixed by version 4.1.2: `sanitize-html` gets it as a
dependency, `mailparser` 3.15.12 bundles it with its HTML converter (the audit
does not see bundled code, so check `mailparser/dist/vendor` when it is updated).
The affected functions were not called by Leoposta before the update either.

`package.json` holds `@zone-eu/mailsplit` at 5.4.32 for `mailparser` (`overrides`).
Version 5.4.33 gives an empty attachment two bytes
(`server/lib/emptyAttachment.test.js`). Its new handling of attachments without an
empty line after their headers is therefore not included. Remove the override when
a later version passes that test.

The full `npm audit` still reports findings in development and build-time
packages only (among them `cross-spawn`, `glob`, `minimatch` and `parse5`). They process
trusted build inputs and are not shipped in the app. They are tracked until upstream releases a fix, and
Dependabot proposes updates monthly.
