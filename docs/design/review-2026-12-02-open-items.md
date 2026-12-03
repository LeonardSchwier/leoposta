# Open items of the 2026-11-21 review

Agreed with the owner in chat on 2026-12-02: do items 1–8 of the "still open" list.

1. **A damaged state file is now reported.** `readJsonFile` tells `onAside`
   about each file it sets aside. `lib/state.js` keeps the list in memory as
   `damagedFiles` (name, `movedTo`, time; never the content), and
   `GET /api/status` returns it. `DamagedFilesNotice.svelte` shows one alert per
   file above the main pane, also on the setup screen. Each alert says in plain
   words what was lost and where the old file is kept. Dismiss is remembered per
   `movedTo` in `localStorage`, so a later incident is shown again.
2. **Key files are written like state files.** `writePrivate` and the keyring
   use `writeFileAtomic` (temp file, fsync, rename). At start, a stale
   `<name>.<pid>.tmp` in the data directory and in `pgp-keys/` is removed,
   because it holds the whole key. A temp file of a live pid is left alone.
3. **`scheduled.json` stays small.** A sent mail loses `text`, `html`,
   `attachments` and `bcc`, and gets `sentAt`. Sent entries older than 30 days
   are pruned on every scheduler tick. Pending and failed entries are never
   pruned.
4. **The Scheduled panel.** It opens from the sidebar under Apps. It reads
   `GET /api/scheduled`, which now lists only the requesting account's mail, as
   summaries without bodies. Pending mail can be cancelled. Failed mail shows
   the error and can be edited (`GET /api/scheduled/:id` returns it whole) or
   discarded. Sent mail shows when it went out and the refused recipients.
   `DELETE` is scoped to the account too.
5. **Unsent mail opens in Compose.** Outbox → Edit and Scheduled → Edit open the
   message in Compose (`lib/reopenInCompose.ts`, `ComposeDraft.outboxId` /
   `scheduledId`). The original is removed only after Compose sent, queued or
   saved the new version. Closing Compose keeps it.
   - An outbox message being edited is `held`, so a flush (coming back online)
     does not send the old version meanwhile. Closing Compose releases it, and
     the app releases every hold at start.
   - It is sent from the account it was written under (`ComposeDraft.account`).
6. **The right-click menu works from the keyboard.** It has `role="menu"`,
   `menuitem` and `separator`. The first item gets focus. ArrowUp/Down wrap and
   skip dividers, Home/End jump. Escape and Tab close it. While open, the menu
   takes keys in the capture phase, so app shortcuts and Escape-to-deselect do
   not fire behind it. Focus goes back to the opener, unless an item opened a
   dialog that took the focus.
7. **Scheduled mail ids are `crypto.randomUUID()`.** Old numeric ids still work.
8. **Refused recipients are reported.** When the server refuses some recipients
   and accepts the others, nodemailer resolves the send as a success. Its
   `info.rejected` is now passed on: `/api/send` answers `rejected`, Compose
   shows a toast, and a scheduled entry keeps `rejected`. Retrying is pointless
   for a 5xx refusal, so nothing is retried. When every recipient is refused,
   nodemailer rejects the send, as before.

Also fixed: a Compose window opened from a reopened draft or unsent message
never set `data-seeded`, because there was nothing to seed.

Not done: a draft saved from an outbox message of another account goes to the
active account's Drafts (`MailAPI.saveDraft` has no account option).
