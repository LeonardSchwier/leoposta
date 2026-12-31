# Native Leoposta for Android and GrapheneOS

Design for review · 2026-12-29 · Linux baseline 27238df

## Release contract

The first distributed build is an unsigned release APK with the user-facing capabilities of Linux Leoposta. Intermediate developer builds are for tests only. A matching version number alone does not establish parity. The target follows [the feature inventory](../features.md), including changes merged during the port. No separate server, Google account, Play Services, Firebase, analytics or proprietary runtime is required. Each device connects directly to the configured providers. Parity covers features. It does not imply a new cloud service for mirroring preferences, local drafts or private keys.

## Approaches

The requested native Kotlin and Compose interface keeps navigation, accessibility and system integration under Android's control. The proposal is to share domain rules via Rust, which Linux already builds with Tauri. A separate Kotlin implementation of the Node backend would leave two versions of every new rule. Embedding the web interface would reuse more code initially but fall short of native navigation. A remote Node backend would make mail depend on a second machine.

## Boundaries and migration

Keep Linux Svelte and the Node API stable. Introduce a Rust workspace with typed requests, events and error codes. Use UniFFI for Kotlin and a Node native binding for Linux. Preserve a tested Node path for existing web deployments until all their targets can build the binding. Pin toolchains and audit dependency licences before packaging. Use existing protocol and cryptography libraries through adapters. Never implement cryptographic primitives.

1. Capture Linux behaviour with deterministic fixtures and real provider tests. Define account, mailbox, message, operation and error types. Use stable account IDs, mailbox identity, UIDVALIDITY and UID. Invalidate stale IDs on generation change.
2. Extract pure decisions first (identity selection, rule order, retry classification, notification baselines). Compare outputs on the same fixtures before moving each Linux caller. Keep one writer for each operation. Never shadow-send or replay a live mutation to compare outputs.
3. Move sync state machines, queued operations and format handling behind that boundary. Inject interfaces for TLS transports, persistence, clock, secrets and notifications. Keep platform adapters for IMAP/SMTP/DAV and key providers until equivalent shared implementations pass the same tests. Run blocking work off the UI thread, cancel by account generation and discard late results.
4. Deliver Android vertical slices in the order below. Each includes accessible UI, offline and failure paths, tests and Linux comparison. Do not expose incomplete actions.

## DAV behaviour across platforms

The [collection contract](../contracts/dav-collections.json) supplies identical server responses and expected selections to the Linux and Android test suites. Update the cases before changing how either client interprets a collection. Exercise writes on isolated Radicale separately. A remote edit between reading and deleting must leave the newer object intact.

The [selection examples](../contracts/dav-selection.json) name the original
and replacement collections and the expected provider state. In both
interfaces, switch the address book and calendar, reopen them, then save a
contact and an event. Exercise two existing task lists and one newly created
list. Check every destination independently. On Android, a cancelled
selection or failed read keeps the previous default. See the [Android
collection design](android-dav-collections.md).

| Capability | Observable result | Scope |
| --- | --- | --- |
| Direct DAV access | The user can select an address book, event calendar or task list on the configured server. | Both clients. Android currently stores one selection per kind and account. |
| Create a task list | The server stores its name as display text at a fresh URL. The event calendar stays unchanged. | Both clients. Android requires an advertised calendar home. |
| Android system sync | Other Android apps can edit synchronized records through the OS contacts and calendar providers. | Separate Android feature, pending. Requires explicit consent, account isolation, conflict handling and tests for account removal and revocation. |

## Required journeys

| Area | Acceptance on both platforms |
| --- | --- |
| Accounts | Discover or enter TLS settings, import/export without secrets, multiple accounts, aliases, catch-all domains, colours and per-account health and repair. |
| Inbox | Folder CRUD, combined inbox, sorting, threads, selection, search, commands, rules, keywords, move, archive, star, trash, snooze, unsubscribe and folder notifications. |
| Reading | Sanitised HTML and simplified view, CID images, guarded links and image loading, tracking protection, authentication warnings, headers, routing, file saving and image/PDF previews. |
| Writing | Address completion, signatures, threaded replies and forward, formatting, paste and Markdown, spell checking, attachments, drafts, undo, scheduled send, retry and ambiguous delivery handling. |
| Protection | All documented OpenPGP and S/MIME workflows including multiple keys, recovery, publishing, trust and sender checks, encrypted attachments and unlock expiry. |
| DAV | Calendars and every documented view, recurrence and exceptions, invitations, detected events, subscriptions, meeting links, reminders, tasks, contacts, photos, duplicate merge and correspondence. |
| Local work | Copy scope, exclusions, progress, pause/resume, queued edits, conflict handling and storage controls. Preserve existing limits in the feature inventory. |
| Preferences | Privacy switches, rules, account management, regional formats, theme, shortcuts, health, updates and accessible keyboard navigation. |

Proposed platform equivalents require review. GNOME account discovery maps to settings transfer plus Android account setup. GnuPG integration maps to compatible user-controlled key import/export and local operations. Non-exportable keys remain with their provider. The proposed first release covers local keys only on Android. This is a platform exception requiring explicit approval. Never silently export desktop private keys. GNOME window controls become Android system navigation and adaptive panes. Desktop restart prompts map to Android installer updates signed with the same external key. The separately postponed widget remains outside Linux parity.

## Phone experience

Use Compose, system fonts, scalable text, light/dark palettes, TalkBack labels and at least 48 dp touch targets. Start with Android 10 (API 29), arm64 and x86_64. Retain the Leoposta icon and colours. On phones use a drawer, virtualised list and full-screen reader. Back restores selection and scroll. Swipe rows for reversible actions and swipe in the reader to change messages. Provide visible equivalents. Keep compose, reply and move within thumb reach. Expand to adjacent panes on large screens. Persist editing state across rotation and process death.

Use a restricted renderer only for sanitised mail content. Disable scripts, bridges, local file access and direct network access. Resolve CID content within the current message. Route permitted remote images through the privacy policy. Use Android document pickers and scoped temporary sharing grants.

## Local data and delivery

Wrap per-account encryption keys with Android Keystore and encrypt the database and attachment cache. Exclude private data from backups and logs. Support a system biometric or device credential lock. Keep signing and decryption passphrases in memory only, honour the documented expiry and clear on lock. After first device unlock, the proposed app lock allows the mail worker to use transport credentials for sync and already prepared outgoing messages. It blocks interactive access and new private-key operations. Jobs needing a locked private key wait for user unlock. Locked notifications hide content. Remove account keys, jobs and cached data on removal.

Persist a durable outbox before scheduling. Give each send one owning device. Show delays when offline or suspended. Reconcile uncertain SMTP completion against Sent and require user intervention when ambiguous. Never retry an uncertain delivery automatically. Queue offline edits transactionally and surface conflicts. Test concurrent Linux and Android actions on the same mailbox, including duplicate rule execution and snooze recovery.

The [offline DAV copy](android-offline-dav.md) stores each selected collection separately. Keep manual synchronization explicit. Preserve pending drafts across lock, compare the live UID, ETag and original text, and verify any interrupted update against the server before offering another write. The system contacts and calendar databases are outside this scope.

## Google-free notifications

Off by default. Request notification permission on opt-in. Start a user-visible foreground service from the user's action for continuous monitoring, with a stop action and separate quiet status and mail channels. Verify the foreground service type and restrictions for each target SDK before enabling it. Do not assume unlimited data-sync runtime. Watch selected folders with IMAP IDLE within provider connection limits. Renew before timeout and reconcile UIDs after each reconnect. Establish a baseline without notifying old mail. Persist deduplication per account, mailbox generation and UID. Stop on removal, disable or revoked credentials. Back off with jitter on transient failures. Use scheduled catch-up for unsupported IDLE, excess folders or service restrictions. Surface degraded mode and last sync. Doze and provider limits may delay delivery.

## Keeping releases aligned

The [catalogue comparison](android-parity-continuity.md) protects existing case references during the port. New feature IDs require tests on both platforms even while older gaps are being closed.

Add a versioned capability catalogue with stable IDs for every documented behaviour, linked Linux and Android scenario IDs, reviewed OS equivalents and expected provider-side effects. Require catalogue review for feature changes. CI must reject missing, skipped or failing scenarios, stale test references and unreviewed exclusions. Match results from the same commit. A reviewer must check for features absent from the catalogue. Until initial coverage is complete, publish coverage gaps and block APK release. After parity, gate feature merges on both platforms.

Run Playwright against real Dovecot, SMTP and Radicale with both folder layouts. Run corresponding Compose instrumentation against the same isolated fixtures and assert server state independently. Include offline/restart, interrupted sends, stale UIDs, malformed mail, denied permissions, idle reconnect, large mailboxes and locked screen tests. Run Linux WebKitGTK smoke and repository gates. Verify on a Google-free emulator and GrapheneOS device before release, using a separate test-signed build with fictional accounts. Inspect release manifest, dependencies, native ABIs, alignment and absence of signatures. Produce SHA-256 and unsigned APK from CI without signing secrets. Installation requires separate signing.
