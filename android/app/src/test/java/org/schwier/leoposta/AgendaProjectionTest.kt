package org.schwier.leoposta

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

internal fun agendaRow(start: String, end: String = "", extra: String = "", uid: String = "case", etag: String = "\"v1\""): DavResource {
    val lines = listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:$uid", "SUMMARY:$uid",
        "DTSTART$start", if (end.isEmpty()) "" else "DTEND$end", extra, "END:VEVENT", "END:VCALENDAR")
    val raw = lines.filter(String::isNotEmpty).joinToString("\r\n", postfix = "\r\n")
    return DavResource("/dav/list/$uid.ics", etag, DavDocument(raw, DavKind.Event))
}

internal fun contractRows(): List<DavResource> {
    val rows = agendaContract.getJSONArray("events")
    fun param(text: String) = if (text.length == 8) ";VALUE=DATE:$text" else ":$text"
    return List(rows.length()) { i ->
        val row = rows.getJSONObject(i)
        agendaRow(param(row.getString("start")), param(row.getString("end")),
            "X-KEEP:fixture", row.getString("uid"))
    }
}

class AgendaProjectionTest {
    private val utc = ZoneOffset.UTC
    private val berlin = ZoneId.of("Europe/Berlin")
    private val agenda = AgendaDates.days(agendaFocus, AgendaMode.Agenda)

    @Test fun sharedDaysHaveExclusiveEndsAndMeetingsGetParallelLanes() {
        val result = AgendaProjection.build(contractRows(), agenda, berlin)
        assertFalse(result.incomplete)
        val days = agendaContract.getJSONArray("days")
        assertEquals(List(days.length()) { days.getJSONObject(it).getString("date") }, result.days.keys.map { it.toString() })
        for (i in 0 until days.length()) {
            val row = days.getJSONObject(i)
            val uids = row.getJSONArray("uids")
            val items = result.days.getValue(LocalDate.parse(row.getString("date")))
            assertEquals(List(uids.length()) { uids.getString(it) }, items.map { it.row.document.field("UID") })
            assertTrue(items.all { it.date.toString() == row.getString("date") })
        }
        val (trip, planning, call) = result.days.getValue(agendaFocus)
        assertTrue(trip.allDay)
        assertFalse(planning.allDay)
        assertEquals(540, planning.top)
        assertEquals(90, planning.height)
        assertEquals(600, call.top)
        assertEquals(60, call.height)
        assertEquals(listOf(0, 1), listOf(planning.lane, call.lane))
        assertEquals(listOf(2, 2), listOf(planning.lanes, call.lanes))
        assertEquals(60, result.days.getValue(agendaFocus.plusDays(1)).last().height)
    }

    @Test fun halfOpenGroupsReuseLanesAndClipOvernightSegments() {
        val rows = listOf(agendaRow(":20270209T233000", ":20270210T003000", uid = "night"),
            agendaRow(":20270210T003000", ":20270210T010000", uid = "early"),
            agendaRow(":20270210T010000", ":20270210T030000", uid = "long"),
            agendaRow(":20270210T013000", ":20270210T020000", uid = "first"),
            agendaRow(":20270210T020000", ":20270210T023000", uid = "second"),
            agendaRow(":20270210T030000", ":20270210T033000", uid = "late"))
        val result = AgendaProjection.build(rows.reversed(), listOf(agendaFocus.minusDays(1), agendaFocus), utc)
        val first = result.days.getValue(agendaFocus.minusDays(1)).single()
        assertEquals(1410, first.top)
        assertEquals(30, first.height)
        val items = result.days.getValue(agendaFocus)
        assertEquals(0, items.first().top)
        assertEquals(30, items.first().height)
        assertEquals(first.start, items.first().start)
        assertEquals(listOf(1, 1, 2, 2, 2, 1), items.map { it.lanes })
        assertEquals(listOf(0, 0, 0, 1, 1, 0), items.map { it.lane })
    }

    @Test fun localDayMarginIncludesUtcAndKnownZoneAndKeepsFloatingTimes() {
        val rows = listOf(agendaRow(":20270209T233000Z", ":20270210T003000Z", uid = "utc"),
            agendaRow(";TZID=America/New_York:20270209T230000", ";TZID=America/New_York:20270210T000000", uid = "zoned"),
            agendaRow(":20270210T090000", ":20270210T100000", uid = "wall"))
        val items = AgendaProjection.build(rows, listOf(agendaFocus), berlin).days.getValue(agendaFocus)
        assertEquals(listOf(30, 300, 540), items.map { it.top })
        val west = ZoneId.of("America/Los_Angeles")
        val upcoming = agendaRow(":20270211T010000Z", ":20270211T030000Z")
        assertEquals(1020, AgendaProjection.build(listOf(upcoming), listOf(agendaFocus), west).days.getValue(agendaFocus).single().top)
        assertEquals(540, AgendaProjection.build(listOf(rows.last()), listOf(agendaFocus), west).days.getValue(agendaFocus).single().top)
    }

    @Test fun recurringMasterUsesOriginalLocalClockExceptCancelledAndMovedInstances() {
        val extra = "RRULE:FREQ=DAILY;COUNT=4\nEXDATE:20270211T090000\nEND:VEVENT\n" +
            "BEGIN:VEVENT\nUID:case\nRECURRENCE-ID:20270212T090000\nSTATUS:CANCELLED\nDTSTART:20270212T090000\nEND:VEVENT\n" +
            "BEGIN:VEVENT\nUID:case\nRECURRENCE-ID:20270213T090000\nSUMMARY:Later\nDTSTART:20270214T140000\nDTEND:20270214T153000"
        val row = agendaRow(":20270210T090000", ":20270210T100000", extra)
        val result = AgendaProjection.build(listOf(row), agenda, utc)
        assertFalse(result.incomplete)
        assertEquals(listOf(agendaFocus, agendaFocus.plusDays(4)), result.days.keys.toList())
        val moved = result.days.getValue(agendaFocus.plusDays(4)).single()
        assertSame(row, moved.row)
        assertEquals("Later", moved.occurrence.document.field("SUMMARY"))
        assertEquals(agendaFocus.plusDays(3), moved.occurrence.original)
        assertEquals(LocalDateTime.of(2027, 2, 14, 14, 0), moved.start)
        assertFalse(AgendaShift.canShift(moved, utc))
    }

    @Test fun unknownZonesGapsAndInvalidWireDataDoNotBecomeGuessedAppointments() {
        val rows = listOf(agendaRow(";TZID=Unknown/City:20270210T090000", ";TZID=Unknown/City:20270210T103000"),
            agendaRow(":20270210T256000", ":20270210T270000"), agendaRow(":20270210T140000", ":20270210T130000"))
        for (row in rows) {
            val result = AgendaProjection.build(listOf(row), agenda, berlin)
            assertTrue(result.incomplete)
            assertTrue(result.days.isEmpty())
        }
        val gap = LocalDate.of(2027, 3, 28)
        val missing = agendaRow(";TZID=Europe/Berlin:20270328T023000", ";TZID=Europe/Berlin:20270328T033000")
        assertTrue(AgendaProjection.build(listOf(missing), listOf(gap), berlin).incomplete)
        val extra = agendaRow(":20270210T090000", ":20270210T100000", "RRULE:FREQ=HOURLY")
        assertTrue(AgendaProjection.build(listOf(extra), agenda, utc).incomplete)
    }

    @Test fun boundedWorkSignalsOverflowAndPropagatesCancellation() {
        val daily = agendaRow(":20270210T090000", ":20270210T100000", "RRULE:FREQ=DAILY")
        val view = AgendaProjection.build(List(300) { daily }, agenda, utc)
        assertTrue(view.incomplete)
        assertTrue(view.days.values.sumOf { it.size } in 1 until 9000)
        var calls = 0
        assertThrows(CancellationException::class.java) {
            AgendaProjection.build(List(300) { daily }, agenda, utc) {
                if (++calls == 5) throw CancellationException()
            }
        }
        assertEquals(5, calls)
        assertTrue(AgendaProjection.build(emptyList(), emptyList(), utc).days.isEmpty())
    }

    @Test fun aRepeatedSourceClockCannotBeConvertedByPickingTheEarlierOffset() {
        val date = LocalDate.of(2027, 10, 31)
        val repeated = agendaRow(";TZID=Europe/Berlin:20271031T021500", ";TZID=Europe/Berlin:20271031T033000")
        val foreign = AgendaProjection.build(listOf(repeated), listOf(date), utc)
        assertTrue(foreign.incomplete)
        assertTrue(foreign.days.isEmpty())
        val local = AgendaProjection.build(listOf(repeated), listOf(date), berlin).days.getValue(date).single()
        assertEquals(135, local.top)
        assertFalse(AgendaShift.canShift(local, berlin))
    }

    @Test fun anAdditionalTimeNeverInheritsTheMasterClockByDateAlone() {
        val row = agendaRow(":20270210T090000", ":20270210T100000", "RDATE:20270211T170000")
        val next = agendaFocus.plusDays(1)
        val view = AgendaProjection.build(listOf(row), listOf(agendaFocus, next), utc)
        assertEquals(540, view.days.getValue(agendaFocus).single().top)
        val added = view.days[next].orEmpty()
        if (added.isEmpty()) assertTrue(view.incomplete) else {
            assertEquals(next.atTime(17, 0), added.single().start)
            assertEquals(next.atTime(18, 0), added.single().end)
        }
    }

    @Test fun theRecurringEndUsesElapsedTimeButAnExplicitExceptionKeepsItsOwnEnd() {
        val before = LocalDate.of(2027, 3, 27)
        val day = before.plusDays(1)
        val rule = "RRULE:FREQ=DAILY;COUNT=2"
        fun recurrence(extra: String) = agendaRow(";TZID=Europe/Berlin:20270327T013000",
            ";TZID=Europe/Berlin:20270327T033000", extra)
        val row = recurrence(rule)
        val view = AgendaProjection.build(listOf(row), listOf(before, day), berlin)
        assertFalse(view.incomplete)
        assertEquals(before.atTime(3, 30), view.days.getValue(before).single().end)
        val during = view.days.getValue(day).single()
        assertEquals(day.atTime(1, 30), during.start)
        assertEquals(day.atTime(4, 30), during.end)
        assertEquals(180, during.height)
        val exception = recurrence(rule + "\nEND:VEVENT\nBEGIN:VEVENT\nUID:case\nSUMMARY:Shorter\n" +
            "RECURRENCE-ID;TZID=Europe/Berlin:20270328T013000\nDTSTART;TZID=Europe/Berlin:20270328T013000\n" +
            "DTEND;TZID=Europe/Berlin:20270328T034500")
        val explicit = AgendaProjection.build(listOf(exception), listOf(day), berlin)
        assertEquals(day.atTime(3, 45), explicit.days.getValue(day).single().end)
    }

    @Test fun trueUtcInstantsSharingOneDisplayedClockStillOccupyTheDay() {
        val date = LocalDate.of(2027, 10, 31)
        val utcRow = agendaRow(":20271031T003000Z", ":20271031T013000Z")
        val result = AgendaProjection.build(listOf(utcRow), listOf(date), berlin)
        assertFalse(result.incomplete)
        val item = result.days.getValue(date).single()
        assertEquals(date.atTime(2, 30), item.start)
        assertEquals(date.atTime(2, 30), item.end)
        assertEquals(ZoneOffset.ofHours(2), item.startOffset)
        assertEquals(ZoneOffset.ofHours(1), item.endOffset)
        assertTrue(item.height > 0)
        assertFalse(AgendaShift.canShift(item, berlin))
        assertNull(AgendaShift.changes(item, 0, 15, false, berlin))
    }

    @Test fun oneExpensiveSeriesIsCancellableWhileExpandingBeforeAnyResultsExist() {
        val longRunning = agendaRow(":00010101T090000", ":00010101T100000", "RRULE:FREQ=MONTHLY;COUNT=1000000")
        var probes = 0
        assertThrows(CancellationException::class.java) {
            AgendaProjection.build(listOf(longRunning), listOf(LocalDate.of(5000, 1, 1)), utc) {
                if (++probes == 20) throw CancellationException()
            }
        }
        assertEquals(20, probes)
    }

    @Test fun exceptionExpansionChecksCancellationEvenWhenOverridesAreOutsideTheWindow() {
        val overrides = (1..30).joinToString("") {
            val day = LocalDate.of(2031, 1, it).toString().replace("-", "")
            "\nEND:VEVENT\nBEGIN:VEVENT\nUID:case\nRECURRENCE-ID:" + day + "T090000\nDTSTART:" + day + "T110000"
        }
        val row = agendaRow(":20270210T090000", ":20270210T100000", "RRULE:FREQ=DAILY;COUNT=1" + overrides)
        var calls = 0
        assertThrows(CancellationException::class.java) {
            AgendaProjection.build(listOf(row), listOf(LocalDate.of(2032, 1, 1)), utc) {
                if (++calls == 16) throw CancellationException()
            }
        }
        assertEquals(16, calls)
    }

    @Test fun shortAppointmentsUseParallelTouchAreasWithoutChangingTheirPrintedMinutes() {
        val records = listOf(
            agendaRow(":20270210T090000", ":20270210T090500", uid = "tiny"),
            agendaRow(":20270210T091500", ":20270210T092000", uid = "next"),
            agendaRow(":20270210T094500", ":20270210T095000", uid = "touch"),
            agendaRow(":20270210T233100", ":20270210T233300", uid = "night-first"),
            agendaRow(":20270210T235800", ":20270210T235900", uid = "night-second")
        )
        val list = AgendaProjection.build(records, listOf(agendaFocus), utc).days.getValue(agendaFocus)
        assertEquals(listOf(540, 555, 585, 1411, 1438), list.map { it.top })
        assertEquals(listOf(5, 5, 5, 2, 1), list.map { it.height })
        assertEquals(listOf(2, 2, 1, 2, 2), list.map { it.lanes })
        assertEquals(listOf(0, 1, 0, 0, 1), list.map { it.lane })
    }

    @Test fun anExplicitListOfMasterAndEveningTimesDoesNotDuplicateTheMaster() {
        val row = agendaRow(":20270210T090000", ":20270210T100000", "RDATE:20270210T090000,20270210T170000,20270210T170000")
        val view = AgendaProjection.build(listOf(row), listOf(agendaFocus), utc)
        assertFalse(view.incomplete)
        assertEquals(listOf(540, 1020), view.days.getValue(agendaFocus).map { it.top })
        assertEquals(listOf(60, 60), view.days.getValue(agendaFocus).map { it.height })
    }

    @Test fun weekdayLoopAllowsCancellationBeforeReturningItsFirstBatch() {
        val row = agendaRow(":20270208T090000", ":20270208T100000", "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;COUNT=7")
        val monday = LocalDate.of(2027, 2, 8)
        var calls = 0
        assertThrows(CancellationException::class.java) {
            row.document.days(monday, monday.plusWeeks(1)) {
                if (++calls == 12) throw CancellationException()
            }
        }
        assertEquals(12, calls)
        assertEquals(7, row.document.days(monday, monday.plusWeeks(1)).size)
    }

    @Test fun exclusionsMatchOnlyTheRequestedTimeOfDay() {
        val date = agendaFocus.plusDays(1)
        for ((time, remaining) in listOf("170000" to 540, "090000" to 1020)) {
            val row = agendaRow(":20270210T090000", ":20270210T100000",
                "RRULE:FREQ=DAILY;COUNT=2\nRDATE:20270211T170000\nEXDATE:20270211T$time")
            val view = AgendaProjection.build(listOf(row), listOf(date), utc)
            assertFalse(view.incomplete)
            assertEquals(listOf(remaining), view.days.getValue(date).map { it.top })
        }
    }

    @Test fun cancelledEveningAdditionLeavesTheRegularMorningIntact() {
        val date = agendaFocus.plusDays(1)
        val row = agendaRow(":20270210T090000", ":20270210T100000",
            "RRULE:FREQ=DAILY;COUNT=2\nRDATE:20270211T170000\nEND:VEVENT\nBEGIN:VEVENT\nUID:case\n" +
                "RECURRENCE-ID:20270211T170000\nSTATUS:CANCELLED")
        val view = AgendaProjection.build(listOf(row), listOf(date), utc)
        assertFalse(view.incomplete)
        assertEquals(listOf(540), view.days.getValue(date).map { it.top })
    }

    @Test fun twoMovedStartsOnOneDateKeepTheirOwnIdentities() {
        val date = agendaFocus.plusDays(1)
        val row = agendaRow(":20270210T090000", ":20270210T100000",
            "RRULE:FREQ=DAILY;COUNT=2\nRDATE:20270211T170000\nEND:VEVENT\nBEGIN:VEVENT\nUID:case\n" +
                "RECURRENCE-ID:20270211T090000\nDTSTART:20270211T111500\nEND:VEVENT\nBEGIN:VEVENT\nUID:case\n" +
                "RECURRENCE-ID:20270211T170000\nDTSTART:20270211T181500")
        val view = AgendaProjection.build(listOf(row), listOf(date), utc)
        assertFalse(view.incomplete)
        assertEquals(listOf(675, 1095), view.days.getValue(date).map { it.top })
        assertFalse(row.document.canEditOccurrence())
    }

    @Test fun utcExclusionMatchesNamedEveningAtTheSameInstant() {
        val date = agendaFocus.plusDays(1)
        val row = agendaRow(";TZID=Europe/Berlin:20270210T090000", ";TZID=Europe/Berlin:20270210T100000",
            "RRULE:FREQ=DAILY;COUNT=2\nRDATE;TZID=Europe/Berlin:20270211T170000\nEXDATE:20270211T160000Z")
        val view = AgendaProjection.build(listOf(row), listOf(date), berlin)
        assertFalse(view.incomplete)
        assertEquals(listOf(540), view.days.getValue(date).map { it.top })
    }

    @Test fun dateEditorCannotTargetAnotherTimeOfDay() {
        val row = agendaRow(":20270210T090000", ":20270210T100000",
            "RRULE:FREQ=DAILY;COUNT=2\nEXDATE:20270211T170000")
        assertFalse(row.document.canEditOccurrence())
        val override = agendaRow(":20270210T090000", ":20270210T100000",
            "RRULE:FREQ=DAILY;COUNT=2\nEND:VEVENT\nBEGIN:VEVENT\nUID:case\n" +
                "RECURRENCE-ID:20270211T170000\nSTATUS:CANCELLED")
        assertFalse(override.document.canEditOccurrence())
    }

    @Test fun instantWithoutEndInRepeatedHourAppearsAsOneMinute() {
        val date = LocalDate.of(2027, 10, 31)
        val view = AgendaProjection.build(listOf(agendaRow(":20271031T003000Z")), listOf(date), berlin)
        assertFalse(view.incomplete)
        val item = view.days.getValue(date).single()
        assertEquals(150, item.top)
        assertEquals(1, item.height)
        assertEquals(ZoneOffset.ofHours(2), item.startOffset)
        assertFalse(AgendaShift.canShift(item, berlin))
    }

    @Test fun exhaustedSeriesBudgetCannotReportACompleteEmptyWindow() {
        val date = LocalDate.of(5000, 1, 1)
        val row = agendaRow(":00010101T090000", ":00010101T100000", "RRULE:FREQ=MONTHLY;COUNT=1000000")
        val view = AgendaProjection.build(listOf(row), listOf(date), utc)
        assertTrue(view.incomplete || view.days[date]?.singleOrNull()?.top == 540)
    }

    @Test fun changingOnlyTheTitleKeepsElapsedTimeInTheSpringInstance() {
        val date = LocalDate.of(2027, 3, 28)
        val row = agendaRow(";TZID=Europe/Berlin:20270327T013000", ";TZID=Europe/Berlin:20270327T033000",
            "RRULE:FREQ=DAILY;COUNT=2")
        val item = row.document.instance(date)
        assertEquals("DTEND;TZID=Europe/Berlin:20270328T043000", item.property("DTEND"))
        val edited = DavDocument(row.document.changeOccurrence(date, mapOf("SUMMARY" to "Moved title")), DavKind.Event)
        val updated = edited.instance(date)
        assertEquals("Moved title", updated.field("SUMMARY"))
        assertEquals(item.property("DTEND"), updated.property("DTEND"))
        val result = AgendaProjection.build(listOf(DavResource(row.href, row.etag, edited)), listOf(date), berlin)
        assertFalse(result.incomplete)
        assertEquals(date.atTime(4, 30), result.days.getValue(date).single().end)
    }

    @Test fun instanceRetainsItsSeparateEndZoneWhenTheStartOffsetChanges() {
        val row = agendaRow(";TZID=Europe/Berlin:20270327T090000", ":20270327T100000Z", "RRULE:FREQ=DAILY;COUNT=2")
        val date = LocalDate.of(2027, 3, 28)
        val edited = DavDocument(row.document.changeOccurrence(date, mapOf("SUMMARY" to "New title")), DavKind.Event)
        assertEquals("DTEND:20270328T090000Z", edited.instance(date).property("DTEND"))
    }

    @Test fun aNonexistentRecurringStartCannotProduceATitleOnlyOverride() {
        val row = agendaRow(";TZID=Europe/Berlin:20270327T023000", ";TZID=Europe/Berlin:20270327T043000",
            "RRULE:FREQ=DAILY;COUNT=2")
        val date = LocalDate.of(2027, 3, 28)
        assertThrows(IllegalArgumentException::class.java) {
            row.document.changeOccurrence(date, mapOf("SUMMARY" to "New title"))
        }
    }

    @Test fun anAmbiguousComputedEndCannotBeStoredAsAnUnqualifiedWallTime() {
        val row = agendaRow(":20271030T003000Z", ";TZID=Europe/Berlin:20271030T033000",
            "RRULE:FREQ=DAILY;COUNT=2")
        val date = LocalDate.of(2027, 10, 31)
        assertThrows(IllegalArgumentException::class.java) {
            row.document.instance(date)
        }
    }

    @Test fun eventValidationRejectsReverseInstantsEvenWithMatchingOrLaterWallClocks() {
        for (finish in listOf("090000", "100000")) {
            val row = agendaRow(";TZID=Europe/Berlin:20270327T090000", ";TZID=Asia/Tokyo:20270327T$finish")
            assertThrows(IllegalArgumentException::class.java) {
                row.document.render(mapOf("SUMMARY" to "New title"))
            }
        }
        val forward = agendaRow(";TZID=Asia/Tokyo:20270327T090000", ";TZID=Europe/Berlin:20270327T090000")
        val kept = DavDocument(forward.document.render(mapOf("SUMMARY" to "New title")), DavKind.Event)
        assertEquals("DTEND;TZID=Europe/Berlin:20270327T090000", kept.property("DTEND"))
    }

    @Test fun eventEditingPreservesNamedAndFloatingInputAndRejectsAGap() {
        val named = agendaRow(";TZID=Europe/Berlin:20270328T013000", ";TZID=Europe/Berlin:20270328T043000")
        val changes = mapOf("DTEND" to "2027-03-28 03:30:00")
        assertTrue(named.document.render(changes).contains("DTEND;TZID=Europe/Berlin:20270328T033000"))
        val floating = agendaRow(":20270328T013000", ":20270328T043000")
        assertTrue(floating.document.render(changes).contains("DTEND:20270328T033000"))
        assertThrows(IllegalArgumentException::class.java) {
            named.document.render(mapOf("DTEND" to "2027-03-28 02:30:00"))
        }
    }
    @Test fun springGapKeepsValidDaysAndAdditions() {
        val first = LocalDate.of(2027, 3, 27)
        for (extra in listOf("RRULE:FREQ=DAILY;COUNT=3\nEXDATE;TZID=Europe/Berlin:20270329T023000",
            "RDATE;TZID=Europe/Berlin:20270328T023000,20270329T023000")) {
            val row = agendaRow(";TZID=Europe/Berlin:20270327T023000", ";TZID=Europe/Berlin:20270327T043000", extra)
            val view = AgendaProjection.build(listOf(row), List(3) { first.plusDays(it.toLong()) }, berlin)
            assertTrue(view.incomplete)
            assertEquals(if (extra.startsWith("RRULE")) listOf(first) else listOf(first, first.plusDays(2)), view.days.keys.toList())
        }
    }

    @Test fun sharedBudgetKeepsEarlierResults() {
        val old = agendaRow(":19000101T090000", ":19000101T100000", "RRULE:FREQ=MONTHLY;COUNT=1000")
        var probes = 0
        val rows = listOf(agendaRow(":20270210T090000")) + List(3999) { old }
        val view = AgendaProjection.build(rows, listOf(agendaFocus), utc) { probes++ }
        assertTrue(view.incomplete)
        assertTrue(probes < 150000)
        assertEquals(540, view.days.getValue(agendaFocus).single().top)
    }
    @Test fun durationSurvivesAdditionalDatesAndCancellation() {
        val date = LocalDate.of(2027, 2, 1)
        val row = agendaRow(":20270201T090000", "", "DURATION:PT45M\nRDATE:20270201T170000,20270201T190000\nEXDATE:20270201T090000\nEND:VEVENT\nBEGIN:VEVENT\nUID:local\nRECURRENCE-ID:20270201T170000\nSTATUS:CANCELLED", "local")
        val view = AgendaProjection.build(listOf(row), listOf(date), utc)
        assertFalse(view.incomplete)
        val item = view.days.getValue(date).single()
        assertEquals(date.atTime(19, 0), item.start)
        assertEquals(date.atTime(19, 45), item.end)
        val match = agendaMatches(listOf(row), listOf(date), utc, "") {}.rows.single()
        assertEquals(item.end, match.item?.end)
        val plain = agendaRow(":20270201T090000", "", "DURATION:PT45M")
        assertThrows(IllegalArgumentException::class.java) {
            plain.document.render(mapOf("DTEND" to "2027-02-01 10:00"))
        }
    }

    @Test fun excludedOriginalStillShowsExplicitReplacementOnce() {
        val row = agendaRow(":20270210T090000", ":20270210T100000", "RRULE:FREQ=DAILY;COUNT=2\nEXDATE:20270211T090000\nEND:VEVENT\nBEGIN:VEVENT\nUID:case\nRECURRENCE-ID:20270211T090000\nDTSTART:20270211T110000")
        val date = agendaFocus.plusDays(1)
        val view = AgendaProjection.build(listOf(row), listOf(date), utc)
        assertEquals(660, view.days.getValue(date).single().top)
    }
    @Test fun durationDayWindowsAgreeWithTheMonthAndExcludeTheEnd() {
        val row = agendaRow(";VALUE=DATE:20270210", "", "DURATION:P3D")
        val dates = List(4) { agendaFocus.plusDays(it.toLong()) }
        val month = AgendaProjection.build(listOf(row), dates, utc)
        assertEquals(dates.take(3), month.days.keys.toList())
        for (day in dates) {
            val view = AgendaProjection.build(listOf(row), listOf(day), utc)
            assertFalse(view.incomplete)
            assertEquals(month.days[day]?.size, view.days[day]?.size)
        }
    }

    @Test fun weekLongAdditionsAndRecurringDurationsRemainVisibleOnTheirLastDay() {
        for (rule in listOf("RDATE;VALUE=DATE:20270217", "RRULE:FREQ=WEEKLY;COUNT=2")) {
            val row = agendaRow(";VALUE=DATE:20270210", "", "DURATION:P1W\n$rule")
            val day = agendaFocus.plusDays(13)
            val view = AgendaProjection.build(listOf(row), listOf(day), utc)
            assertEquals(day.minusDays(6), view.days.getValue(day).single().start.toLocalDate())
        }
    }

    @Test fun nominalDaysPrecedeElapsedMinutesAcrossSpringAndFallTransitions() {
        for ((start, day, hour) in listOf(
            Triple("20270324", LocalDate.of(2027, 3, 28), 4),
            Triple("20271027", LocalDate.of(2027, 10, 31), 2)
        )) {
            val row = agendaRow(";TZID=Europe/Berlin:" + start + "T013000", "", "DURATION:P4DT120M")
            val view = AgendaProjection.build(listOf(row), listOf(day), berlin)
            assertFalse(view.incomplete)
            assertEquals(day.atTime(hour, 30), view.days.getValue(day).single().end)
        }
    }
}
