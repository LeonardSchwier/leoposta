<p align="center"><img src="assets/icons/leoposta.svg" alt="Leoposta app icon: a white envelope with a soft shadow on a glossy blue rounded tile" width="96" height="96"></p>

# Leoposta

A modern, web-based mail client with a clean, familiar native-mail UX.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/inbox-dark.png"><img src="assets/screenshots/inbox-light.png" alt="Leoposta inbox with an invitation open: an Accept, Maybe and Decline card above the message" width="760"></picture></p>

<table>
<tr>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/warning-dark.png"><img src="assets/screenshots/warning-light.png" alt="A warning banner on a mail whose sender could not be verified"></picture><br><sub>Authentication warning and simplified view</sub></td>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/newsletter-dark.png"><img src="assets/screenshots/newsletter-light.png" alt="A newsletter with a tracking pixel blocked and an Unsubscribe banner"></picture><br><sub>Tracking protection and one-click Unsubscribe</sub></td>
</tr>
<tr>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/calendar-year-dark.png"><img src="assets/screenshots/calendar-year-light.png" alt="The calendar in year view"></picture><br><sub>Calendar, year view</sub></td>
<td width="50%"><picture><source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/preferences-dark.png"><img src="assets/screenshots/preferences-light.png" alt="Preferences with a sidebar and cards"></picture><br><sub>Preferences</sub></td>
</tr>
</table>

The pictures show the desktop interface (GNOME style) in WebKitGTK, the engine of the desktop app, against a fictional mailbox, calendar and address book (`example.test` addresses only). They are regenerated with `npm run screenshots`; Calendar (month) and Contacts are in `assets/screenshots/` too.

Documentation: [ARCHITECTURE.md](ARCHITECTURE.md), [docs index](docs/README.md), [decision records](docs/adr), [glossary](docs/glossary.md).

## Features

- IMAP/SMTP with multiple accounts; attachments, signature, scheduled send, **Undo Send** (30 s by default)
- Calendar invitations in mail (Accept, Maybe, Decline, Add to Calendar), calendar with month, week and year views, contacts (CalDAV/CardDAV)
- **Privacy and safety**, each switchable: tracking protection, link protection, authentication warnings (SPF/DKIM/DMARC), simplified HTML view; remote images blocked by default; sanitised HTML; one-click unsubscribe for newsletters
- OpenPGP signing and encryption (own keys, optionally the keys of GnuPG)
- Spell check, date and time format of your choice, filter rules, virtualised list, light and dark theme
- Offline reading of what you opened, and a send queue (service worker + IndexedDB); a full local copy is in progress (design: `docs/design/offline-sync.md`); installable PWA and a Tauri desktop app with a GNOME look

## Status

Measured on 2026-12-10 on the default branch with the command in the last column.

| Area | State | Verified by |
|------|-------|-------------|
| Unit and component tests (Vitest) | 796 passing in 98 files | `npm test` |
| Server tests (node:test) | 649 passing | `npm run test:server` |
| End-to-end against real Dovecot, Radicale and an SMTP sink (Playwright) | 457 test cases in 47 files, run for the PWA and the desktop build and for both folder layouts | `npm run test:e2e:real` |
| Fast end-to-end against a fake IMAP server | 3 passing | `npm run test:e2e` |
| Typecheck, lint, production build | clean | `npm run typecheck`, `npm run lint`, `npm run build` |
| Dependency audit | runtime clean; build-time findings documented | [SECURITY.md](SECURITY.md) |
| Desktop (Tauri) | built and smoke-tested under WebKitGTK in CI | `tests/desktop/run-desktop-smoke.sh` |
| Published releases | none yet | [CHANGELOG.md](CHANGELOG.md) |

What the app does: [docs/features.md](docs/features.md). Open work: [ROADMAP.md](ROADMAP.md).

## Run it on Fedora and Debian

A container image is built by [CI](.github/workflows/image.yml) for amd64 and arm64
and attached to the `latest-image` release, so no registry login is needed.

```bash
curl -LO https://github.com/LeonardSchwier/leoposta/releases/download/latest-image/leoposta-image-linux-amd64.tar.gz
podman load -i leoposta-image-linux-amd64.tar.gz      # Fedora; on Debian: docker load -i ...
podman run -d --name leoposta -p 127.0.0.1:3001:3001 -v leoposta-data:/data \
  ghcr.io/leonardschwier/leoposta:latest               # on Debian: docker run ...
```

Then open <http://localhost:3001>. Ports, volume, environment variables, the arm64
download and the verification record are in
[docs/running-in-a-container.md](docs/running-in-a-container.md).

## Tech Stack

- **Frontend**: Svelte 5, TypeScript, Tailwind CSS
- **Backend**: Node.js, Express, ImapFlow, Nodemailer
- **Build**: Vite

## Getting Started

### Prerequisites

- Node.js 18+ (CI and the container use 22)
- npm 9+

### Installation

```bash
# Clone the repo
git clone https://github.com/LeonardSchwier/leoposta.git
cd leoposta

# Install dependencies
npm install

# Configure your mail account
# (via the Settings panel in the UI)

# Start the backend
npm run server

# Start the frontend (in a new terminal)
npm run dev
```

### Production Build

```bash
npm run build
npm run preview
```

## Credentials

What is stored where. All files live in the data directory, which is created with mode 0700; files are written with mode 0600 and are git-ignored. The directory is `LEOPOSTA_DATA_DIR` if set, else `$XDG_DATA_HOME/leoposta` (default `~/.local/share/leoposta`); a checkout that already keeps its state in `server/` keeps using it.

| File | Contents |
|------|----------|
| `accounts.json` | All accounts, including the IMAP and SMTP passwords in plain text (unless supplied by environment, see below) |
| `scheduled.json` | Queued scheduled mails: recipients, bodies, attachments |
| `rules.json`, `rule-cursors.json` | Filter rules and how far each rule has processed |
| `ui-state.json` | The active account and the settings of the Preferences dialog |
| `pgp-keys/<account id>.asc` | The PGP private key of each account (stays passphrase protected if it was imported that way); removed with its account |
| `pgp_publics.asc` | Public keys of other people (one keyring for all accounts) |

The mail you have opened is also kept in your browser's IndexedDB for offline reading; clearing the site data removes it.

A state file the server cannot read (cut short by a crash, not valid JSON) is not deleted and does not stop the server from starting: it is renamed to `<name>.corrupt-<time>` and the server starts without it. That copy still holds the old settings and passwords in plain text: recover what you need from it, then delete it. Saves go through a temp file and a rename, so a crash leaves the previous file whole; a file that was cut short before this change is handled the same way.

Older versions kept one `pgp_private.asc` for all accounts. On first use it is copied to every account that has no key of its own (it used to decrypt the mail of all of them, so nothing becomes unreadable) and then deleted. Remove it in Settings → PGP from accounts it does not belong to.

The PGP passphrase is never stored; unlock the key at runtime with `POST /api/pgp/unlock` (per account via `x-account`; kept in memory for 15 minutes; accounts holding the same key unlock together). Five wrong passphrases lock the route for the rest of a minute (`429 too_many_attempts` with `Retry-After`). An old `pgp_passphrase.txt` is ignored; delete it.

To keep passwords out of `account.json`, set `LEOPOSTA_IMAP_PASS` and/or `LEOPOSTA_SMTP_PASS` in the server environment. They override the file value and are never written back.

## API authentication

Every `/api` route except `GET /api/health` requires the header
`x-leoposta-token`. Set `LEOPOSTA_TOKEN` for the server; if unset, a random
token is generated and printed once at start. Give the frontend the same value
through `VITE_LEOPOSTA_TOKEN` at build time. (`GET /api/idle` also accepts
`?token=` because `EventSource` cannot set headers. Attachment downloads send the
header, so their URLs carry no token.)

## API

All routes, their parameters and what they do: [docs/api.md](docs/api.md).

## Development

### Testing

```bash
# Unit tests
npm test

# E2E tests
npm run test:e2e
```

### Code Quality

```bash
# Type check
npm run typecheck
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and [SECURITY.md](SECURITY.md) to report a vulnerability.

## Why this repository is best practice

- **Tests prove behaviour, at three levels.** Unit, server and browser journeys run on every push: [ci.yml](.github/workflows/ci.yml), [tests/e2e](tests/e2e/mail.spec.ts).
- **A browser test fails on any console error.** Silent runtime errors cannot ship: [fixtures.ts](tests/e2e/fixtures.ts).
- **The test mailbox is local and fictional.** No real account or network is needed: [imap.cjs](scripts/dummy/imap.cjs), [seed.json](tests/e2e/seed.json).
- **Types are checked in CI.** Type errors fail the build: [package.json](package.json).
- **Untrusted mail HTML is sanitised and tracking is blocked.** [sanitizeHtml.ts](src/lib/sanitizeHtml.ts), tested in [sanitizeHtml.test.ts](src/__tests__/sanitizeHtml.test.ts).
- **The local API requires a token, compared in constant time.** [auth.js](server/lib/auth.js).
- **The desktop shell has a strict content security policy.** [tauri.conf.json](src-tauri/tauri.conf.json), asserted in [tauriConf.test.ts](src/__tests__/tauriConf.test.ts).
- **Secrets stay out of git and files are mode 0600.** What is stored where is documented: [Credentials](#credentials), [.gitignore](.gitignore).
- **Workflow actions are pinned to commit SHAs with least-privilege permissions.** [ci.yml](.github/workflows/ci.yml), [release.yml](.github/workflows/release.yml).
- **Dependencies are updated monthly and audited.** [dependabot.yml](.github/dependabot.yml), [SECURITY.md](SECURITY.md).
- **The API surface is snapshot-tested.** An accidental route change fails a test: [routes.snapshot.test.js](server/routes.snapshot.test.js).
- **Design tokens come from one shared package, not copies.** [@leonardschwier/leoforma](package.json) tokens are mapped in [app.css](src/app.css); components stay local because they are Svelte.
- **Process is documented and honest.** [ROADMAP.md](ROADMAP.md), [CONTRIBUTING.md](CONTRIBUTING.md), [CHANGELOG.md](CHANGELOG.md), [PR template](.github/pull_request_template.md).

## License

MIT

### Third-party assets

Some files keep their own licence (e.g. the Adwaita icons, CC-BY-SA-3.0-US):
see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
