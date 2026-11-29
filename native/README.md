# native/ — Rust-native leoposta (WIP)

Work in progress: a native Rust implementation of the leoposta backend (and,
later, the UI). The Svelte + Node app in `src/`/`server/` remains the shipping
product until this is feature-complete. Spec and milestones:
[`../docs/design/rust-native.md`](../docs/design/rust-native.md). Tracked in
`ROADMAP.md` (`[~] Rust-native implementation`).

## Layout

| crate | status | contents |
|---|---|---|
| `crates/core` | tested | types mirroring the REST API, MIME parsing (mail-parser), attachment part-ids, PGP armored detect + **recursive nested decrypt** (pgp/rpgp), minimal HTML sanitizer |
| `crates/imap` | tested + smoke | async-imap client: connect (rustls or cleartext), login, LIST, SELECT+STATUS, FETCH list/full, UID MOVE/COPY, STORE flags, EXPUNGE |
| `crates/cli` | smoke | `leoposta-cli folders \| list [FOLDER] [LIMIT] \| show FOLDER UID` — dev tool, config from `LEOPOSTA_IMAP_*` env |
| `crates/smtp`, `crates/store`, `crates/api`, `crates/ui` | planned | lettre send/scheduled, offline store, REST/Tauri surface, native UI |

## Build & test

```bash
cargo test --workspace        # unit tests (synthetic data only — privacy gate)
cargo build --workspace
```

Smoke against the dummy IMAP server:

```bash
LEO_IMAP_SEED=tests/e2e/seed.json node scripts/dummy/imap.cjs &   # 127.0.0.1:1143
LEOPOSTA_IMAP_HOST=127.0.0.1 LEOPOSTA_IMAP_PORT=1143 LEOPOSTA_IMAP_TLS=false \
LEOPOSTA_IMAP_USER=u LEOPOSTA_IMAP_PASS=p \
  cargo run -p leoposta-cli -- list INBOX 50
```

Note: `scripts/dummy/imap.cjs` was tightened to emit strictly valid IMAP
(`* OK [UNSEEN n]`, quoted strings instead of `{0}` literals, no spaces inside
FETCH parens) so strict parsers (imap-proto) accept it; imapflow accepts it too.
