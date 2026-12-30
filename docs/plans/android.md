# Native Android and Linux parity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a native offline mail client and prevent future Linux and Android features diverging.

**Architecture:** Keep Svelte and Node working. Share decisions through Rust with thin UniFFI and Node adapters. Android owns the native views, secure storage, services and connections to providers.

**Tech Stack:** Kotlin, Compose, JDK 17, Android SDK 36, Rust, Node 22, Playwright and Compose instrumentation.

**Spec:** [Approved Android design](../design/android.md) and [living inventory](../features.md)

## Global Constraints

Minimum API 29. Build arm64-v8a and x86_64. No Play Services, trackers or remote LeoPosta server.
Use fictional test data only. Require TLS, isolate accounts and keep secrets out of logs.
The first distributed APK must be unsigned and cover all journeys. Keep intermediate developer builds local.
Run each new test before implementation, confirm the expected failure, then run it again after implementation.
Use the isolated feature branch. Commit only reviewed paths with repository attribution.

## Second development build

The native UI and host transport checks now cover the scenarios described in [the Android notes](../../android/README.md). The first shared rule uses primitive JNI arguments on Android and WebAssembly on Linux. Check the [catalogue](../android-parity.json) for outstanding evidence. A task stays open while any of its required journeys or device checks are pending.

## Third development build

The next paired tests cover provider lookup, STARTTLS, sender identities, local previews, formatted paste, contact merge, calendar overrides and offline flags. Keep the catalogue open for untested behaviour. Run the transport checks in both IMAP layouts and verify the resulting unsigned APK separately from the debug instrumentation packages.

## Review Focus

- Reinstall and restore must not reuse another account's credentials.
- UID reuse after UIDVALIDITY changes must not surface old notifications.
- A lost SMTP acknowledgement must not cause duplicate delivery.
- A screen lock during decryption must discard late plaintext.
- A skipped test must never satisfy parity.

---

## 1. Executable parity contract

- [ ] In `scripts/android-parity.test.js` assert rejection of duplicate IDs, missing platform, skipped test, wrong revision and empty report. Run `node --test scripts/android-parity.test.js`.
- [ ] Add `docs/android-parity.json` with one record per behaviour from docs/features.md. Example schema `{"id":"mail.notify.folder","linux":"new-mail-notification.spec.ts","android":"NotificationTest.selectedFolders"}`. Record explicit reviewed equivalents for OS integrations.
- [ ] In `scripts/android-parity.js` implement `check(catalogue, linuxResults, androidResults, sha)` returning sorted failures. Require actual passing cases from both reports on that revision. Run the tests and verify empty Android coverage blocks distribution.
- [ ] In `.github/workflows/android.yml` run the checker on push and pull request. Report gaps during porting. Require zero for release and for feature merges after parity.

## 2. Android build and account vault

- [x] Add `android/verify-apk.sh` checking package org.schwier.leoposta, API floor, launchable activity, no debug flag, both native ABIs, zip alignment, absent signing block and absent v1 signatures. Verify missing APK fails.
- [x] Set up `android/{settings.gradle.kts,build.gradle.kts,gradle.properties,gradlew,gradle/wrapper}` and `android/app/{build.gradle.kts,src/main/AndroidManifest.xml}`. Pin build inputs. Leave release signing unset. Use the existing icon. Run `cd android && ./gradlew assembleRelease`.
- [ ] Use paths under `android/app/src/{main,test,androidTest}/java/org/schwier/leoposta/` below. Test `VaultTest.kt` for locked access, removal, restored ciphertext, rotation and late callbacks. Implement `Vault.kt` with Keystore-wrapped per-account keys, encrypted local storage, backup exclusion and a generation check.
- [ ] Test `AccountTest.kt` with provider-settings and settings-export journeys. Implement `MainActivity.kt`, `AccountScreen.kt`, `Accounts.kt` for manual entry, discovery, import/export, identities, error recovery and biometric or PIN lock. Verify two accounts survive process restart without leaking data.

## 3. Shared core and mail monitoring

- [ ] In `core/tests/notifications.rs` assert baseline yields no alerts, duplicate UID yields none, UID advance yields one and generation change resets. Run `cargo test --manifest-path core/Cargo.toml`.
- [ ] Implement `core/src/lib.rs` and `core/src/notifications.rs` with `advance(previous, validity, sorted_uids) -> (cursor, arrivals)`. Generate bindings in `core/android` and `core/node`. Test both against identical JSON vectors. Compare with `server/lib/newMail.js` before switching Linux decisions.
- [ ] Extend `tests/e2e-real/new-mail-notification.spec.ts` with reconnect and provider state assertions. In `NotificationTest.kt` exercise selected folders, denied permissions, offline catch-up and account removal. Verify one alert per new UID and correct deep link.
- [ ] Implement `MailMonitor.kt`, `ImapSession.kt` and `CatchUpWorker.kt` with foreground status and stop, legal service type, IDLE renewal, bounded reconnect, folder limits, scheduled fallback and lock redaction. Verify on API 29 and 36 with Doze and process restart.

## 4. Native inbox, reader and writing

- [ ] Pair `MailboxTest.kt` with Playwright mailbox journeys in `tests/e2e-real/android-parity.spec.ts`. Check combined inbox account isolation, selection, ordering, thread membership, search, folder CRUD and reversible row actions against Dovecot. Implement `MailboxScreen.kt`, `Folders.kt` and `MessageStore.kt` using stable UID identities and paged lists.
- [ ] Test `ReaderTest.kt` for remote content blocked, CID isolation, links, headers, accessibility, attachment previews, unsubscribe and authentication warnings. Implement `Reader.kt` and `AttachmentStore.kt`. Verify navigation restores scroll and rotation preserves state.
- [ ] Pair `ComposeTest.kt` with `sending.spec.ts` and `sender-aliases.spec.ts`. Verify MIME at the SMTP sink, threading, replies, forward, Markdown, paste, formatting, signatures, spell checking, contacts and drafts. Implement `ComposeScreen.kt`, `MimeWriter.kt` and shared `core/src/identity.rs`.
- [ ] Pair `DeliveryTest.kt` with `send-reliability.spec.ts` and `undo-send.spec.ts`. Implement durable `Outbox.kt` and `core/src/delivery.rs`. Assert one provider delivery after double tap, cancellation before deadline, schedule recovery and no automatic resend after unknown completion.

## 5. Offline, protection, DAV and settings

- [ ] Mirror every offline-*.spec.ts case in `OfflineTest.kt`. Implement `SyncWorker.kt` and `core/src/sync.rs`. Test scoped copy, pause, replay, conflicts, progress, stale IDs, large messages, disk exhaustion and restart. Verify server state after reconnect.
- [ ] Test `RuleTest.kt` with two active clients, first-match ordering, snooze return and keywords. Implement `RulesScreen.kt` and `core/src/rules.rs` with the Linux baseline semantics.
- [ ] Pair `ProtectionTest.kt` with pgp*.spec.ts and smime.spec.ts. Implement `KeyScreen.kt` and `ProtectedMail.kt` through audited libraries. Exercise recovery, publication, trust, sender checks, encrypted attachments, 15-minute expiry and lock during decryption.
- [ ] Pair `DavTest.kt` with calendar, invitation, contacts and offline DAV journeys. Implement `DavStore.kt`, `CalendarScreen.kt`, `TasksScreen.kt` and `ContactsScreen.kt`. Check recurrence exceptions, meeting links, subscriptions, reminders, duplicate merge and edits against Radicale.
- [ ] In `SettingsTest.kt` cover all preference sections, shortcuts, health actions, themes, large text and system update behaviour. Implement `SettingsScreen.kt` and `Health.kt`. Reconcile every catalogue entry with actual test names.

## 6. Verification and handoff

- [ ] Run `npm run check`, `npm run test:e2e:real` and `tests/desktop/run-desktop-smoke.sh`. Compare PWA and Linux results for both layouts. Run Rust tests and `cd android && ./gradlew lint test connectedDebugAndroidTest assembleRelease`.
- [ ] Test a separate test-signed build on Google-free Android and GrapheneOS. Inspect dependencies and manifest. Run `android/verify-apk.sh android/app/build/outputs/apk/release/app-release-unsigned.apk` and parity checker before exporting APK and SHA-256.
- [ ] Obtain independent review, resolve findings, update ROADMAP and finish the branch only after the above passes.
