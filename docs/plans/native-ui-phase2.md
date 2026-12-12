# Native UI phase 2 (GNOME) — plan

Spec: [`docs/design/native-ui.md`](../design/native-ui.md) §3–§4, §10, §12
steps 7–13. One pull request per package, each through the full pre-push
gate (`skills/verification.md`).

| # | Package | Spec | State |
|---|---|---|---|
| 1 | Sidebar rows, message-list rows, symbolic icons instead of emoji | §4.3, §4.4, §10 | done (#29) |
| 2 | Preferences dialog + primary menu (Preferences, Keyboard Shortcuts, About) | §3.6, §3.4 | done (#30) |
| 3 | Toasts with Undo, banners, status pages (empty states) | §3.5, §3.7 | this PR |
| 4 | Popovers and menus, context-menu restyle | §3.4 | open |
| 5a | Reading-pane toolbar: icons only with tooltips, More menu, Show Headers | §4.2 | this PR |
| 5b | Per-pane header bars, adaptive layout | §4.2, §4.5, §4.6 | open |
| 7 | Preferences as a sidebar-and-cards page (structure like an admin console, GNOME rows) | §3.6 | open |
| 8 | README screenshots of the new look (fictional data only) | — | open |
| 6 | macOS skin and window chrome | §6–§9 | token layer done (`macos.css`); chrome, Rust shell, icons, layout need a Mac |

## Package 1 tasks

1. Icons. Test: `src/__tests__/icons.test.ts` (every name resolves, both
   licences, no unused file, no script). Files: `src/lib/icons.ts`,
   `src/assets/icons/adwaita/*`, `src/assets/icons/gnome-idk/*`,
   `THIRD_PARTY_NOTICES.md`. Verify: `npx vitest run src/__tests__/icons.test.ts`.
2. Sidebar markup. Test: `src/__tests__/Sidebar.test.ts` "Sidebar in the
   GNOME sidebar style". File: `src/components/Sidebar.svelte`. Verify:
   `npx vitest run src/__tests__/Sidebar.test.ts`.
3. List row markup. Test: `src/__tests__/messageListRow.test.ts`. File:
   `src/components/MessageList.svelte`. Verify: `npx vitest run
   src/__tests__/messageListRow.test.ts src/__tests__/a11yKeyboard.test.ts`.
4. GNOME geometry and pane colours. File: `src/styles/gnome.css`. Test:
   `tests/e2e-real/native-ui.spec.ts` "GNOME sidebar and message rows".
   Verify: `npm run test:e2e:real -- native-ui.spec`.
5. Renamed control in older journeys ("Compose" → "New Message"):
   `tests/e2e-real/ui.spec.ts`. Verify: `npm run test:e2e:real -- ui.spec`.
6. Gate: lint, typecheck, `npm test`, `npm run test:server`,
   `npm run test:e2e:real` (both layouts, both projects),
   `tests/desktop/run-desktop-smoke.sh`, factory checks.

## Package 2 tasks

1. Global keys and the shortcut list. Test: `src/__tests__/shortcuts.test.ts`.
   File: `src/lib/shortcuts.ts`.
2. Menu accelerators and name. Test: `src/__tests__/contextMenuKeyboard.test.ts`.
   File: `src/components/ContextMenu.svelte`.
3. Primary menu in the folder header bar, Settings row removed. Test:
   `src/__tests__/Sidebar.test.ts`. Files: `src/components/Sidebar.svelte`,
   `src/lib/icons.ts`, `src/styles/gnome.css`.
4. Build info. Test: `scripts/build-info.test.js`. Files:
   `scripts/build-info.js`, `vite.config.ts`, `vitest.config.ts`,
   `src/lib/appInfo.ts`.
5. Dialogs. Test: `src/__tests__/appDialogs.test.ts`. Files:
   `src/components/Dialog.svelte`, `ShortcutsDialog.svelte`, `AboutDialog.svelte`.
6. Wiring and preferences chrome. Files: `src/App.svelte`,
   `src/components/Settings.svelte`, `src/styles/gnome.css`. Test:
   `tests/e2e-real/native-ui.spec.ts` "main menu …", updated journeys via
   `openPreferences()`, `tests/e2e-real/search.spec.ts` ('?' opens the
   window), `tests/e2e/mail.spec.ts`.
7. Gate as in package 1.

## Package 3 tasks

1. Server answers carry the new UID. Test: `server/removal.test.js`.
   Files: `server/lib/removal.js`, `server/routes/mail.js`.
2. Undo info from actions. Test: `src/__tests__/messageActions.test.ts`.
   Files: `src/lib/messageActions.ts`, `src/api/index.ts`.
3. Batch and undo wording. Test: `src/__tests__/undo.test.ts`. File: `src/lib/undo.ts`.
4. Toast buttons. Test: `src/__tests__/toast.test.ts`. Files:
   `src/components/Toast.svelte`, `src/__tests__/ToastHarness.svelte`.
5. StatusPage and Banner. Test: `src/__tests__/feedbackWidgets.test.ts`.
   Files: `src/components/StatusPage.svelte`, `Banner.svelte`,
   `MessageList.svelte`, `MessageView.svelte`, `App.svelte`.
6. Journey: `tests/e2e-real/native-ui.spec.ts` "toasts: …"; empty-state
   titles in older journeys are now "No Messages" / "No Results".
7. Gate as in package 1.
