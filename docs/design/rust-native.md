# Design: Rust-native leoposta (WIP)

Status: **work in progress** on branch `wip/rust-native`, code under `native/`.
The existing Svelte + Node app stays the shipping product until the Rust
implementation is feature-complete; nothing in `src/` or `server/` changes
because of this work.

## Why

The Node backend (`server/`, ~IMAP via imapflow, SMTP via nodemailer, PGP via
openpgp) is the biggest trust surface and the heaviest part of the desktop
bundle (bundled node binary + node_modules + engine libs, see
`scripts/bundle-backend.sh`). A native Rust core removes that whole class:
single static binary, memory-safe MIME/PGP parsing, no JS runtime.

## Target architecture

```
native/
├── Cargo.toml            # workspace
└── crates/
    ├── core/             # leoposta-core: pure logic, no I/O
    │   ├── types         #   Account, Folder, MailMessage, Attachment, PgpStatus
    │   ├── mime          #   raw message -> MailMessage (mail-parser)
    │   ├── attachments   #   attachment extraction with stable part ids
    │   ├── pgp           #   armored detect + recursive decrypt (rpgp), key store
    │   ├── sanitize      #   HTML sanitizer for mail bodies
    │   └── rules         #   filter/rules engine (later)
    ├── imap/             # leoposta-imap: async-imap client (list/fetch/move/flags/idle)
    ├── smtp/             # leoposta-smtp: lettre (send, scheduled) — later
    ├── store/            # offline cache + accounts + scheduled (sled or sqlite) — later
    ├── api/              # axum REST mirroring /api/* OR direct Tauri commands — later
    ├── ui/               # native UI (iced or egui) — later
    └── cli/              # leoposta-cli: folders/list/show smoke binary (dev tool)
```

The JS frontend talks to the backend over `REST /api/*` today. Two endgames:
(a) Rust backend serving the same REST API (drop-in replacement, WebView stays),
(b) full native UI. Milestone order below assumes (a) first, then (b).

## Milestones

1. **Workspace + core** (this branch): `cargo test` green for `leoposta-core`;
   `leoposta-imap` + `leoposta-cli` compile; CLI smoke-tested against
   `scripts/dummy/imap.cjs` (127.0.0.1:1143).
2. REST parity: `leoposta-api` serves the routes `server/routes.snapshot.json`
   lists, backed by leoposta-imap; Playwright e2e suite runs against it.
3. SMTP + scheduled send + outbox flush (lettre).
4. PGP full parity (sign/encrypt send, key management UI data, nested decrypt).
5. Offline store + sync (IDLE), rules engine, DAV (calendar/contacts).
6. Native UI; retire Node bundle.

## Semantics carried over from the JS implementation

- Attachment ids are stable part identifiers; downloads resolve id -> bytes.
- PGP: `processPgp` semantics — armored detection, key-block passthrough,
  recursive decrypt of nested encryption up to 5 layers, keep last good
  plaintext on inner failure, signature status attached.
- Delete/move are optimistic in the UI with rollback; 404 means "gone on the
  server" and drops the row.
- Multi-select + bulk actions, drag&drop moves — UI-side, but the API must
  accept batch operations.

## Privacy gate

No personal data in the repo: tests use synthetic messages and freshly
generated throwaway PGP keys; no real credentials, keys, or mail content are
committed. (Same gate as commit a7349e4 for the JS side.)

## Build/test

```bash
cargo test --workspace          # unit tests
node scripts/dummy/imap.cjs &   # dummy IMAP on 127.0.0.1:1143
LEOPOSTA_IMAP_HOST=127.0.0.1 LEOPOSTA_IMAP_PORT=1143 LEOPOSTA_IMAP_TLS=false \
LEOPOSTA_IMAP_USER=u LEOPOSTA_IMAP_PASS=p \
  cargo run -p leoposta-cli -- list
```
