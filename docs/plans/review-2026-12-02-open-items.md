# Plan: 2026-11-21 open items 1–8

Design: [`docs/design/review-2026-12-02-open-items.md`](../design/review-2026-12-02-open-items.md).
Branch `fix/review-open-items` from `main` f9a9cd2 (all gates green there).
Each task was done RED → GREEN.

- [x] 7, 3, 4 (server), 8 (server): `server/scheduledApi.test.js` → `server/routes/send.js`.
- [x] 2: `server/pgpKeyFiles.test.js` → `server/lib/pgp.js`.
- [x] 1 (server): `server/lib/jsonFile.test.js`, `server/stateFiles.test.js` → `jsonFile.js`, `state.js`, `index.js`.
- [x] 1 (app): `damagedFilesNotice.test.ts` → `DamagedFilesNotice.svelte`, `App.svelte`.
- [x] 4, 5, 8 (app): `editUnsent.test.ts`, `offlineOutbox.test.ts` → `reopenInCompose.ts`, `ScheduledMail.svelte`, `Outbox.svelte`, `Compose.svelte`, `offlineQueue.ts`, `App.svelte`, `Sidebar.svelte`.
- [x] 6: `contextMenuKeyboard.test.ts` → `ContextMenu.svelte`.
- [x] E2E: `tests/e2e-real/unsent.spec.ts`, `tests/e2e-real/damaged-state.spec.ts`; SMTP sink refuses `refused-…@`.
- [x] Gate: typecheck, `npm test`, `npm run test:server`, ReDoS, build, legacy e2e, `npm run test:e2e:real`, desktop smoke.
