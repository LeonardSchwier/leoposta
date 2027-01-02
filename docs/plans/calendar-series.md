# Whole-series CalDAV changes

Apply the [shared example](../contracts/calendar-series.json) under the
[series design](../design/calendar-series.md). Use only disposable local
resources. The existing calendar worktree has a green lint and unit baseline.

1. In `tests/e2e-real/calendar-series.spec.ts`, seed three resources
   with `new Dav(user)` using the browser's current month in place of
   the sample month, floating timestamps, `CATEGORIES:Retained` and the
   original UID on both components. Use the calendar UI to edit the simple
   series then change the first series from day 8 with All dates selected.
   Check the times in the UI after reopening, the wire fields for both
   resources via `await dav.list(folder)` and the untouched control.
   Cancel a deletion, check the unchanged snapshots, then confirm and
   require only the two unrelated resources. Run
   `npm run test:e2e:real -- calendar-series.spec.ts`.
2. Build the matching Android test in
   `tests/e2e-real/android-series.device.ts` with
   `android/app/src/androidTest/java/org/schwier/leoposta/SeriesDeviceTest.kt`. Use the example's fixed
   month. Add a dedicated route to `tests/e2e-real/android-device.ts`.
   Use two `runDevice` invocations on the same calendar. First edit
   the simple series from day 12 and the first series from day 8 via
   Serie bearbeiten, setting both start and end explicitly. Check the
   original and changed strong ETags. Cancel deletion. Read both
   resources independently before a second launch confirms deletion.
   Use `tests/e2e-real/android-dav-observer.ts` to verify the two
   conditional PUTs and one conditional DELETE. Run
   `npx playwright test -c playwright.android.config.ts android-series.device.ts`
   on both layouts. The pre-change app leaves the exclusion at 09:00.
   On return from the deletion dialog check that the list offers
   Kalenderansicht. Click Abrufen before checking the number of records.
   Opening the dialog clears the result of the previous refresh even
   when deletion is cancelled. Retain the check of all three provider
   versions immediately after cancellation and the complete read back
   after deletion. Repeat the two launches with the same example.
3. In `android/app/src/test/java/org/schwier/leoposta/CalendarSeriesTest.kt`, start with
   `assertTrue("EXDATE:" + nextExcluded in revised)`. Require the dates
   5, 7, 8, 9 and the original override time after `renderSeries`.
   Cover nested alarms, an inherited start, a custom duration, multiple
   exclusions, UTC and named zones. Require IllegalArgumentException on
   date, zone, rule or type changes with exceptions, unsafe local times,
   unsupported extra dates and mixed clocks. Verify the failure against
   the previous classes and run
   `cd android && ./gradlew :app:testDebugUnitTest --tests '*CalendarSeriesTest'`.
4. In `android/app/src/main/java/org/schwier/leoposta/DavDocument.kt` route protected event edits
   through the existing series renderer. Preserve the plain field encoder
   for isolated components. In `android/app/src/main/java/org/schwier/leoposta/DavSeries.kt`
   validate the old and new anchor with `AgendaStamp.read`, replace
   top-level exception times and identities, and rebuild only that master.
   Put validation and date transformations in
   `android/app/src/main/java/org/schwier/leoposta/SeriesClock.kt`. Never touch an alarm's fields.
   In `android/app/src/main/java/org/schwier/leoposta/DavScreen.kt`, allow supported start changes,
   explain the constraints and lock unsupported controls. Repeat step 3,
   then run `cd android && ./gradlew :app:assembleDebugAndroidTest`.
5. Require both named journeys and executed Android unit examples in
   `scripts/android-parity-feeds.test.js` for `calendar.edit-series`
   and `calendar.delete-series`. Update `docs/android-parity.json`
   after observing the missing pair. Run
   `node --test scripts/android-parity-feeds.test.js`. Keep remaining
   limitations visible. Run full comparison on both layouts and the
   project verification checks before publication.
6. In `android/app/src/test/java/org/schwier/leoposta/CalendarSeriesTest.kt`, preserve
   the exclusion on 27 March 2027 and place the *ordinary* 28 March
   occurrence at 02:30 in Europe/Berlin. Reject the missing start or
   end. Repeat for the ambiguous hour in October and a long unbounded
   series. Confirm an ordinary February edit and a title-only change
   still work. Reject end-only time basis changes and report an unknown
   zone as a correctable input error, including when no end was supplied.
   Run `cd android && ./gradlew :app:testReleaseUnitTest --tests '*CalendarSeriesTest'`.
7. In `android/app/src/main/java/org/schwier/leoposta/SeriesClock.kt` validate both changed
   endpoints. Reuse the bounded generator inside
   `android/app/src/main/java/org/schwier/leoposta/DavSeries.kt` for named-zone series with
   up to 400 occurrences. For longer recurrences reject times inside any
   possible future transition interval. Never expand an unbounded rule.
   In `android/app/src/main/java/org/schwier/leoposta/DavScreen.kt`, keep both fields fixed when
   the clock cannot be validated. Repeat step 6 and the shared journeys.
8. In `android/app/src/test/java/org/schwier/leoposta/CalendarSeriesTest.kt`,
   use an escaped comma and semicolon in the UID and a separate UID with
   an absolute trigger in the alarm. Compare the unfolded values after
   the edit. In `android/app/src/main/java/org/schwier/leoposta/SeriesClock.kt`
   compare the exact UID wire value. Check the calendar tests from step 6.
9. Keep an explicit end in the private zone example. Accept a title-only
   correction and reject changed times, mixed zones, invalid minutes,
   reversed intervals and changes to the repeat rule. In
   `android/app/src/main/java/org/schwier/leoposta/DavDocument.kt` pass the
   original record to `requireEventInterval`. In
   `android/app/src/main/java/org/schwier/leoposta/DavSeries.kt` check that
   both times and the rule are identical before validating the local
   interval without resolving its private zone. Run step 6 again.
10. Run `python3 node_modules/agentic-pdlc/factory/run_checks.py --checks comments,escape-hatches`
    with the new files tracked. Keep the guidance about cutoffs, alarms,
    time zones and escaped identities in [the series design](../design/calendar-series.md).
    Keep the explanations for `DavRows.kt` in [the list design](../design/dav-list-ready.md)
    and for `davQueue.js` and `davDelivery.js` in [the delivery design](../design/calendar-draft-delivery.md).
    In those three files, `DavSeries.kt` and `SeriesClock.kt`, remove the
    standalone comment lines. Compare each remaining line with the original,
    rerun the source checks and repeat both clean Android builds.
