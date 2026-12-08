# Native UI phase 2 (GNOME) — plan

Spec: [`docs/design/native-ui.md`](../design/native-ui.md) §3–§4, §10, §12
steps 7–13. One pull request per package, each through the full pre-push
gate (`skills/verification.md`).

| # | Package | Spec | State |
|---|---|---|---|
| 1 | Sidebar rows, message-list rows, symbolic icons instead of emoji | §4.3, §4.4, §10 | this PR |
| 2 | Preferences dialog + primary menu (Preferences, Keyboard Shortcuts, About) | §3.6, §3.4 | open |
| 3 | Toast queue, banners, status pages (empty states) | §3.5, §3.7 | open |
| 4 | Popovers and menus, context-menu restyle | §3.4 | open |
| 5 | Per-pane header bars, reading-pane toolbar icons, adaptive layout | §4.2, §4.5, §4.6 | open |
| 6 | macOS skin and window chrome | §6–§9 | open |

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
