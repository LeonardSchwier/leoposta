# Android calendar views delivery plan

Use [the calendar design](../design/android-calendar-views.md). Begin on a clean worktree with `npm ci --offline`, `npm run lint` and `npm test -- --maxWorkers=1`. Set `M=android/app/src/main/java/org/schwier/leoposta`, `J=android/app/src/test/java/org/schwier/leoposta` and `D=android/app/src/androidTest/java/org/schwier/leoposta`. Run each narrow test before implementing its behavior. Keep the red result in the private work log. Do not log account, event or credential values.

1. Write `docs/contracts/calendar-views.json` with a fixed Wednesday, two overlapping meetings, a date span, midnight end, cross-month trip and first excluded date. Check with `node -e "JSON.parse(require('node:fs').readFileSync('docs/contracts/calendar-views.json'))"`. Use the same values for creation, move and resize on both platforms.
2. Write `src/__tests__/calendarViewsContract.test.ts` against `calendarView.ts` and `dragEvent.ts`. Check the 42 cells, Monday, year, dates, lanes, time shifts and the exact six populated agenda days with `node_modules/.bin/vitest run src/__tests__/calendarViewsContract.test.ts` in more than one time zone. Exercise the real interface against Radicale in `tests/e2e-real/calendar-views.spec.ts`. Freeze the browser clock, seed the example and compare the resulting provider resources after creating, moving and resizing. Run `node_modules/.bin/playwright test -c playwright.real.config.ts calendar-views.spec.ts` on both layouts.
3. In `$J/AgendaProjectionTest.kt`, `$J/AgendaDatesTest.kt` and `$J/AgendaShiftTest.kt` derive the same answers from DAV documents. Exercise overflow, rollover, dates with gaps and ambiguous times, local and UTC, midnight, recurring exceptions and invalid inputs. Use `android/gradlew -p android --offline :app:testDebugUnitTest --tests '*Agenda*'`. In `$M/AgendaDates.kt` implement `AgendaMode` and period math. In `$M/AgendaProjection.kt` build bounded daily entries from `DavResource` and `DavDay`, assigning lanes using the occupied half-open ranges. In `$M/AgendaShift.kt` expose quarter-hour snapping, one-hour defaults and safe DTSTART/DTEND deltas. Re-run the JVM tests.
4. Add a fixture in `tests/e2e-real/android-agenda.device.ts`, register it with `tests/e2e-real/android-device.ts` and `playwright.android.config.ts`, and write `$D/AgendaDeviceTest.kt`. Use a fresh loopback TLS provider and `DeviceDav` to open the launcher with a real device credential. Select the ISO date in the UI. Assert the views, occupied days, empty-hour creation, overlap, cancellation and shifts. Check exact server times, unchanged events and write counts. Run the tests on the isolated emulator.
5. In `$M/DavScreen.kt`, open the calendar independently of list search and row count. Keep dialogs shared, keyed by login and gated by active rows. In `$M/AgendaScreen.kt` add date controls and views, loading and incomplete results, event details and access to existing actions. In `$M/AgendaGrid.kt` implement day/week columns, timed blocks, all-day strip, long press, move/resize and keyboard or accessibility alternatives. Add bounded helper composables as needed. Verify `android/gradlew -p android --offline :app:assembleDebug :app:assembleDebugAndroidTest` and run the real journeys again. On a rejected write keep the previous state and show the failure. Cover revocation and stale inputs.
6. Extend `docs/android-parity.json` for the newly tested rows, preserving prior journeys. Check `node --test scripts/android-parity*.test.js`. Update `android/README.md`, `ROADMAP.md` and the development version in `android/app/build.gradle.kts`. Perform independent code review and address findings with regressions before recording the candidate tree.
7. Follow `skills/verification.md` on the exact candidate including lint, type and privacy checks, frontend, server, core and real suites on both layouts, desktop smoke, native delivery, all Android instrumentation, live parity and a clean verified unsigned build. Verify the signed local copy separately, list uncovered cases and report the digest. Keep all test keys and transient server state out of the repository.

### Review follow-up before step 7

- Use `AgendaRouteTest.kt` to reproduce an unlabelled whole-series action on a resource with an RDATE and repeated rows for one multi-day occurrence. Reuse the projected dates for search and show the scope of any series change in details and the editor. Check cancellation on the device and count all provider writes.
- Reproduce a title-only edit changing a recurring event's duration across the spring clock transition. Keep the end in its original zone, fail safely for an ambiguous end and load occurrence drafts off the UI thread.
- Repeat the RDATE and EXDATE cases in `server/lib/ics.test.js` and the Linux calendar journey in `tests/e2e-real/calendar.spec.ts`. Preserve the original resource after cancellation from either editor or context menu. Run the targeted tests against the previous and current code and include both layouts in the final suite.

- Include an RDATE series with DURATION, a cancelled and a moved exception, and a multi-day duration. Compare a one-day query with the overlapping month, cover the spring and autumn transitions and keep the exclusive end out. Apply one shared projection budget. Keep valid results visible and flag incomplete results on invalid input.
- Reproduce two concurrent clients replacing a single event with a series and changing a series override in `tests/e2e-real/calendar.spec.ts`. Check the resources after stale saves and deletes. Require a verified strong ETag for online writes to existing events. Use a create-only condition for new targets. Check all of the editor, drag, single-date and whole-series paths.
- In `server/lib/offline/` remember which cached calendar resources have verified revisions. Migrate older copies without erasing any pending work. Re-read uncertain tags. Exercise changes from two offline windows in `tests/e2e-real/dav-replay.spec.ts`. Cover revision changes, unsent drafts, moving twice, refusal of stale work, and preservation of the newer draft across reconnect.
- Check requests for a large event near the normal limit. Avoid sending the previous event body twice. Keep the existing request size limit. Verify older and current behavior using independent server reads.

- A queued calendar move can finish under a fallback filename while the calendar is still open. In `src/__tests__/calendarEditor.test.ts` check the displayed location, path and revision on reopening, including a disappearing entry and a delayed response. In `src/components/Calendar.svelte` reload the last visible range before opening an unversioned draft. Only open a matching appointment that is still selected. Keep the existing provider deletion check in `tests/e2e-real/dav-replay.spec.ts` and assert the fresh details in the editor.

- Assemble both a debug app and the instrumentation package before
  running the calendar journeys. A host test alone missed an invalid
  return in the inline Compose key. In `AgendaScreen.kt`, render
  progress or the ready projection using explicit branches. Keep
  calendar lane reuse inclusive at the previous event's end and run
  the projection tests with the build.

- In `AgendaDeviceTest.kt`, after selecting the year or agenda,
  verify the new period and wait for its list to be displayed.
  The previous list disappears while the projection runs in the
  background. Scroll to each requested date and keep the count,
  event overlap, CalDAV, move and resize checks.
  After inspecting the start of the week, scroll the horizontal
  header to Thursday and verify its two appointments. Then scroll
  vertically to the late timed event and check its midnight boundary.

- In the lock journey check the folder page title and the active
  account row after system authentication. The heading and the row
  both show the mailbox. In `DeviceDav.kt` distinguish opening the
  folder list from the inbox and returning to it after unlocking.
  Apply the same navigation to the collection, offline and task tests.
  Require the original access grant to be gone before unlocking and
  continue to verify the server state after returning.
