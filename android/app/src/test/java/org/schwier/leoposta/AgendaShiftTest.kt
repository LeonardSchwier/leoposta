package org.schwier.leoposta

import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import org.junit.Assert.*
import org.junit.Test

class AgendaShiftTest {
    private val zone = ZoneId.of("Europe/Berlin")

    private fun item(row: DavResource, date: LocalDate = agendaFocus, device: ZoneId = zone): AgendaItem =
        AgendaProjection.build(listOf(row), listOf(date), device).days.getValue(date).first()

    @Test fun oneHourCreationAndRolloverUseTheSameWireValues() {
        val create = agendaContract.getJSONObject("create")
        val fields = AgendaShift.defaults(agendaFocus, create.getInt("hour"))
        val doc = DavDocument(newDav(DavKind.Event, fields + ("SUMMARY" to create.getString("title"))), DavKind.Event)
        assertEquals("2027-02-10 13:00:00", doc.field("DTSTART"))
        assertEquals("2027-02-10 14:00:00", doc.field("DTEND"))
        assertEquals(create.getInt("duration"), 60)
        val late = AgendaShift.defaults(LocalDate.of(2028, 12, 31), 23)
        assertEquals("2029-01-01 00:00:00", late["DTEND"])
        for (bad in listOf(-1, 24)) assertThrows(IllegalArgumentException::class.java) { AgendaShift.defaults(agendaFocus, bad) }
        assertThrows(IllegalArgumentException::class.java) { AgendaShift.defaults(LocalDate.MAX, 23) }
    }

    @Test fun quarterHourSnappingRejectsInvalidScaleAndArithmeticOverflow() {
        assertEquals(0, AgendaShift.snap(9f, 80f))
        assertEquals(15, AgendaShift.snap(10f, 80f))
        assertEquals(-30, AgendaShift.snap(-39f, 80f))
        assertEquals(60, AgendaShift.snap(80f, 80f))
        assertEquals(0, AgendaShift.snap(Float.MAX_VALUE, Float.MIN_VALUE))
        for (invalid in listOf(Float.NaN, Float.POSITIVE_INFINITY, Float.NEGATIVE_INFINITY, 0f, -1f)) {
            assertEquals(0, AgendaShift.snap(42f, invalid))
        }
        assertEquals(0, AgendaShift.snap(Float.NaN, 80f))
    }

    @Test fun sharedMoveAndResizeWriteOnlyDatesAndPreserveUnknownProperties() {
        var row = contractRows().first { it.document.field("UID") == agendaContract.getJSONObject("move").getString("uid") }
        for (key in listOf("move", "resize")) {
            val spec = agendaContract.getJSONObject(key)
            val occurrence = item(row)
            assertTrue(AgendaShift.canShift(occurrence, zone))
            val changes = requireNotNull(AgendaShift.changes(occurrence, 0, spec.getInt("minutes"), key == "resize", zone))
            assertEquals(if (key == "move") setOf("DTSTART", "DTEND") else setOf("DTEND"), changes.keys)
            val updated = DavDocument(row.document.render(changes), DavKind.Event)
            assertEquals("DTSTART:" + spec.getString("start"), updated.property("DTSTART"))
            assertEquals("DTEND:" + spec.getString("end"), updated.property("DTEND"))
            assertEquals("X-KEEP:fixture", updated.property("X-KEEP"))
            assertEquals(spec.getString("uid"), updated.field("UID"))
            row = DavResource(row.href, "\"v2\"", updated)
        }
        assertNull(AgendaShift.changes(item(row), 0, 0, false, zone))
        assertNull(AgendaShift.changes(item(row), 0, 14, false, zone))
        assertNull(AgendaShift.changes(item(row), Int.MAX_VALUE, 0, false, zone))
        assertEquals("2027-02-10 09:45:00", AgendaShift.changes(item(row), 0, -180, true, zone)?.get("DTEND"))
    }

    @Test fun elapsedDurationAndOriginalZoneSurviveDaylightSavingTransitions() {
        val date = LocalDate.of(2027, 3, 27)
        val utc = item(agendaRow(":20270327T003000Z", ":20270327T023000Z"), date)
        assertEquals(mapOf("DTSTART" to "2027-03-28 00:30:00Z", "DTEND" to "2027-03-28 02:30:00Z"),
            AgendaShift.changes(utc, 1, 0, false, zone))
        val named = item(agendaRow(";TZID=Europe/Berlin:20270327T013000", ";TZID=Europe/Berlin:20270327T033000"), date)
        val shifted = requireNotNull(AgendaShift.changes(named, 1, 0, false, zone))
        val wire = DavDocument(named.row.document.render(shifted), DavKind.Event)
        assertEquals("DTSTART;TZID=Europe/Berlin:20270328T013000", wire.property("DTSTART"))
        assertEquals("DTEND;TZID=Europe/Berlin:20270328T043000", wire.property("DTEND"))
        val east = item(agendaRow(";TZID=Asia/Tokyo:20270210T170000", ";TZID=Asia/Tokyo:20270210T180000"))
        assertEquals("2027-02-10 17:30:00", AgendaShift.changes(east, 0, 30, false, zone)?.get("DTSTART"))
    }

    @Test fun nonexistentAndAmbiguousTimesCannotBeWritten() {
        for ((date, day) in listOf(LocalDate.of(2027, 3, 27) to "20270327", LocalDate.of(2027, 10, 30) to "20271030")) {
            val before = item(agendaRow(":${day}T023000", ":${day}T033000"), date)
            assertNull(AgendaShift.changes(before, 1, 0, false, zone))
            val finish = item(agendaRow(":${day}T013000", ":${day}T023000"), date)
            assertNull(AgendaShift.changes(finish, 1, 0, true, zone))
        }
        val overlap = agendaRow(":20271031T003000Z", ":20271031T013000Z")
        val result = AgendaProjection.build(listOf(overlap), listOf(LocalDate.of(2027, 10, 31)), zone)
        assertTrue(result.incomplete || result.days.values.flatten().none { AgendaShift.canShift(it, zone) })
    }

    @Test fun partialDuplicateAndRecurringRecordsNeverBecomeQuickChanges() {
        val start = ":20270210T090000"
        val end = ":20270210T100000"
        val rows = listOf(agendaRow(start), agendaRow(start, end, "RRULE:FREQ=DAILY;COUNT=3"),
            agendaRow(start, end, "RDATE:20270214T090000"), agendaRow(start, end, "EXDATE:20270214T090000"),
            agendaRow(start, end, "DTEND:20270210T110000"), agendaRow(start, end, "DTSTART:20270210T080000"),
            agendaRow(start, end, "UID:other"), agendaRow(start, end, "DURATION:PT1H"),
            agendaRow(start, end, "ATTENDEE:mailto:guest@example.test"), agendaRow(start, end, etag = "W/\"weak\""),
            agendaRow(";VALUE=DATE:20270210", ";VALUE=DATE:20270211"), agendaRow(start, end + "Z"))
        for (row in rows) {
            val result = AgendaProjection.build(listOf(row), listOf(agendaFocus), ZoneOffset.UTC)
            for (event in result.days.values.flatten()) {
                assertFalse(AgendaShift.canShift(event, ZoneOffset.UTC))
                assertNull(AgendaShift.changes(event, 0, 15, false, ZoneOffset.UTC))
            }
        }
        val partial = AgendaProjection.build(listOf(agendaRow(start, end), agendaRow(":invalid")), listOf(agendaFocus), zone)
        assertTrue(partial.incomplete)
        assertFalse(AgendaShift.canShift(partial.days.getValue(agendaFocus).single(), zone))
    }

    @Test fun untitledAppointmentsRemainVisibleButCannotEnterAnUnrenderableQuickEdit() {
        val example = agendaRow(":20270210T090000", ":20270210T100000")
        val raw = example.document.raw.lineSequence().filterNot { it.startsWith("SUMMARY:") }.joinToString("\r\n")
        val row = DavResource(example.href, example.etag, DavDocument(raw, DavKind.Event))
        val shown = item(row)
        assertSame(row, shown.row)
        assertTrue(shown.occurrence.document.field("SUMMARY").isEmpty())
        assertFalse(AgendaShift.canShift(shown, zone))
        assertNull(AgendaShift.changes(shown, 0, 15, false, zone))
    }
}
