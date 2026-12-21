# Formatted paste implementation plan

1. Reproduce in `tests/e2e-real/formatted-paste.spec.ts`. Check selection, draft reopening, delivery and quoted replies in both builds with `npm run test:e2e:real -- formatted-paste`.
2. Test and implement `src/lib/composePaste.ts`. Use a local Markdown parser with HTML disabled and a DOMPurify allowlist for both clipboard formats. Run `npm test -- composePaste`.
3. Connect `src/components/Compose.svelte` to an editable fragment and a modal choice. Keep the plain text field for plain mail. Use the same `{body, bodyHtml?}` in all three submissions.
4. Save both MIME parts in `server/lib/drafts.js`. Carry HTML through `src/App.svelte`, `src/lib/reopenInCompose.ts`, `src/components/Outbox.svelte` and `src/components/ScheduledMail.svelte`. Run `npm run test:server` and `npm test -- editUnsent`.
5. Review the compose and delivery paths. Add regression tests before repairs. Run `npm run check`, `npm run check:redos` and the real-stack suite.
