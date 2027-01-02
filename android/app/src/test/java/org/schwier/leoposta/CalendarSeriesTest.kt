package org.schwier.leoposta

import java.io.File
import java.time.LocalDate
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class CalendarSeriesTest {
    private val sample = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/calendar-series.json") }
        .first { it.isFile }.readText().let(::JSONObject)
    private val main = sample.getJSONObject("master")
    private val next = sample.getJSONObject("changed")
    private val moved = sample.getJSONObject("override")
    private val short = sample.getJSONObject("simple")
    private val shift = mapOf("SUMMARY" to main.getString("renamed"),
        "DTSTART" to "2027-02-05 10:00", "DTEND" to "2027-02-05 10:30")

    private fun series(source: JSONObject = main, detached: Boolean = true): String {
        val uid = "UID:" + source.getString("uid")
        val lines = mutableListOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", uid,
            "SUMMARY:" + source.getString("title"), "DTSTART:" + source.getString("start"),
            "DTEND:" + source.getString("end"), "RRULE:" + source.getString("rule"),
            "EXDATE:" + source.getString("excluded"), "CATEGORIES:Retained",
            "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "DESCRIPTION:Keep", "END:VALARM", "END:VEVENT")
        if (detached) lines += listOf("BEGIN:VEVENT", uid, "RECURRENCE-ID:" + moved.getString("recurrenceId"),
            "SUMMARY:" + moved.getString("title"), "DTSTART:" + moved.getString("start"),
            "DTEND:" + moved.getString("end"), "X-OTHER:Keep", "END:VEVENT")
        return (lines + "END:VCALENDAR").joinToString("\r\n", postfix = "\r\n")
    }

    private fun doc(content: String) = DavDocument(content, DavKind.Event)
    private fun dates(content: String) = doc(content).occurrences(LocalDate.of(2027, 2, 1),
        LocalDate.of(2027, 3, 1)).map { it.dayOfMonth }

    @Test fun changingAStartWithOnlyAnExclusionDoesNotBringBackTheDeletedMeeting() {
        assertEquals(1, sample.getInt("version"))
        val original = doc(series(short, false))
        assertTrue(original.writable)
        val edited = original.render(mapOf("DTSTART" to "2027-02-12 10:00", "DTEND" to "2027-02-12 10:30"))
        assertEquals(listOf(12, 14), dates(edited))
        for ((key, field) in mapOf("DTSTART" to "nextStart", "DTEND" to "nextEnd", "EXDATE" to "nextExcluded"))
            assertEquals(key + ":" + short.getString(field), doc(edited).property(key))
    }

    @Test fun editingTheSeriesMovesItsKeysWithoutMovingAnIndependentAppointment() {
        val updated = doc(series()).renderSeries(shift)
        val after = doc(updated)
        assertEquals(main.getString("renamed"), after.field("SUMMARY"))
        assertEquals(listOf(5, 7, 8, 9), dates(updated))
        assertTrue(after.canEditOccurrence())
        assertEquals(main.getString("rule"), after.field("RRULE"))
        for ((key, field) in mapOf("DTSTART" to "start", "DTEND" to "end", "EXDATE" to "excluded"))
            assertEquals(key + ":" + next.getString(field), after.property(key))
        assertTrue("RECURRENCE-ID:" + next.getString("recurrenceId") in updated)
        val exception = after.instance(LocalDate.of(2027, 2, 7))
        assertEquals(moved.getString("title"), exception.field("SUMMARY"))
        assertEquals("DTSTART:" + moved.getString("start"), exception.property("DTSTART"))
        assertEquals("DTEND:" + moved.getString("end"), exception.property("DTEND"))
        for (line in listOf("CATEGORIES:Retained", "X-OTHER:Keep", "TRIGGER:-PT15M", "DESCRIPTION:Keep"))
            assertEquals(1, unfoldDav(updated).count { it == line })
    }

    @Test fun anEscapedSeriesIdentifierAndAnIndependentAlarmRemainIntact() {
        val identifier = "UID:group\\,id\\;schedule"
        val trigger = "TRIGGER;VALUE=DATE-TIME:20270204T140000Z"
        val raw = series().replace("UID:whole", identifier)
            .replace("TRIGGER:-PT15M", "UID:alarm\r\n$trigger")
        val edited = doc(raw).renderSeries(shift)
        val lines = unfoldDav(edited)
        assertEquals(2, lines.count { it == identifier })
        assertEquals(1, lines.count { it == "UID:alarm" })
        assertEquals(1, lines.count { it == trigger })
        assertEquals(listOf(5, 7, 8, 9), dates(edited))
    }

    @Test fun inheritedMeetingTimesFollowTheMasterAndKeepCustomLengths() {
        for ((end, expected) in mapOf("093000" to "104500", "100000" to "110000")) {
            val raw = series().replace("20270207T140000", "20270207T090000").replace("20270207T150000", "20270207T" + end)
            val updated = doc(raw).renderSeries(shift + ("DTEND" to "2027-02-05 10:45"))
            assertTrue("DTSTART:20270207T100000" in updated)
            assertTrue("DTEND:20270207T" + expected in updated)
        }
    }

    @Test fun multipleExclusionsKeepTheirOriginalTimeBasisAcrossDaylightSaving() {
        val raw = series(detached = false).replace("202702", "202703")
            .replace("COUNT=5", "COUNT=30")
            .replace("EXDATE:20270306T090000", "EXDATE:20270306T090000,20270328T090000\r\nEXDATE:20270329T090000")
        val zoned = raw.replace(Regex("(DTSTART|DTEND|EXDATE):"), "$1;TZID=Europe/Berlin:")
        val march = shift.mapValues { it.value.replace("2027-02", "2027-03") }
        val adjusted = doc(zoned).render(march)
        assertTrue("EXDATE;TZID=Europe/Berlin:20270306T100000,20270328T100000" in adjusted)
        assertTrue("EXDATE;TZID=Europe/Berlin:20270329T100000" in adjusted)
        val utc = raw.replace(Regex("(T09[03]000)"), "$1Z")
        val result = doc(utc).render(march.mapValues { if (it.key.startsWith("DT")) it.value + "Z" else it.value })
        assertTrue("EXDATE:20270306T100000Z,20270328T100000Z" in result)
        assertThrows(IllegalArgumentException::class.java) {
            doc(zoned).render(mapOf("DTSTART" to "2027-03-05 02:30", "DTEND" to "2027-03-05 03:00"))
        }
    }

    @Test fun unsupportedChangesCannotSeparateTheRuleFromItsExceptions() {
        val original = series(detached = false)
        val plain = doc(original)
        for (fields in listOf(
            mapOf("RRULE" to ""), mapOf("RRULE" to "FREQ=WEEKLY"),
            mapOf("DTSTART" to "2027-02-06 09:00", "DTEND" to "2027-02-06 09:30"),
            mapOf("DTSTART" to "2027-02-05", "DTEND" to "2027-02-06"),
            mapOf("DTSTART" to "2027-02-05 09:00Z", "DTEND" to "2027-02-05 09:30Z")
        )) assertThrows(IllegalArgumentException::class.java) { plain.render(fields) }

        for (raw in listOf(
            original.replace("EXDATE:", "RDATE:"), original.replace("EXDATE:", "EXRULE:FREQ=MONTHLY\r\nEXDATE:"),
            original.replace("20270206T090000", "20270206T110000"),
            original.replace("20270206T090000", "20270206T090000Z"),
            original.replace("COUNT=5", "COUNT=5;COUNT=4"), original.replace("COUNT=5", "BYHOUR=9"),
            original.replace("EXDATE:", "EXDATE:invalid\r\nEXDATE:"),
        )) {
            assertThrows(IllegalArgumentException::class.java) { doc(raw).render(shift) }
            assertEquals(raw.replace(main.getString("title"), "Other"), doc(raw).render(mapOf("SUMMARY" to "Other")))
        }
    }

    private fun regional(day: String, removed: String, count: String = ";COUNT=5") =
        series(detached = false).replace("20270205", day).replace("20270206", removed)
            .replace("T090000", "T010000").replace("T093000", "T013000").replace(";COUNT=5", count)
            .replace(Regex("(DTSTART|DTEND|EXDATE):"), "$1;TZID=Europe/Berlin:")

    @Test fun anOrdinaryDateBetweenExceptionsCannotBecomeMissingOrAmbiguous() {
        for ((anchor, removed) in listOf("2027-03-26" to "20270327", "2027-10-29" to "20271030")) {
            for (count in listOf(";COUNT=5", ";COUNT=1000", "")) {
                val event = doc(regional(anchor.replace("-", ""), removed, count))
                assertThrows(IllegalArgumentException::class.java) {
                    event.render(mapOf("DTSTART" to "$anchor 02:30", "DTEND" to "$anchor 03:00"))
                }
                val accepted = event.render(mapOf("DTSTART" to "$anchor 11:00", "DTEND" to "$anchor 11:30"))
                assertTrue("EXDATE;TZID=Europe/Berlin:" + removed + "T110000" in accepted)
            }
        }
        val february = doc(regional("20270205", "20270206"))
        assertTrue("DTSTART;TZID=Europe/Berlin:20270205T023000" in february.render(
            mapOf("DTSTART" to "2027-02-05 02:30", "DTEND" to "2027-02-05 03:00")))
    }

    @Test fun anEndOnlyChangeChecksTheRegularDatesAndTheOriginalBasis() {
        val event = doc(regional("20270326", "20270327"))
        assertThrows(IllegalArgumentException::class.java) {
            event.render(mapOf("DTEND" to "2027-03-26 02:30"))
        }
        assertTrue("DTEND;TZID=Europe/Berlin:20270326T040000" in event.render(mapOf("DTEND" to "2027-03-26 04:00")))
        val utc = series(detached = false).replace(Regex("(T09[03]000)"), "$1Z")
        assertThrows(IllegalArgumentException::class.java) {
            doc(utc).render(mapOf("DTEND" to "2027-02-05 10:00"))
        }
        val unsupported = doc(series(detached = false).replace("EXDATE:", "RDATE:"))
        assertThrows(IllegalArgumentException::class.java) {
            unsupported.render(mapOf("DTEND" to "2027-02-05 10:00"))
        }
    }

    @Test fun unknownZonesAndBrokenEndsAreCorrectableInputErrors() {
        val raw = regional("20270205", "20270206")
        val custom = doc(raw.replace("Europe/Berlin", "Example/Custom").replace(
            "DTEND;TZID=Example/Custom:20270205T013000\r\n", ""))
        assertFalse(custom.canShiftSeriesClock())
        assertThrows(IllegalArgumentException::class.java) {
            custom.render(mapOf("DTSTART" to "2027-02-05 10:00"))
        }
        assertEquals("Other", doc(custom.render(mapOf("SUMMARY" to "Other"))).field("SUMMARY"))
        assertThrows(IllegalArgumentException::class.java) {
            doc(raw).render(mapOf("DTEND" to ""))
        }
    }

    @Test fun anUnknownSharedZoneCanSurviveAMetadataEditWithoutInterpretingItsOffset() {
        val raw = regional("20270205", "20270206").replace("Europe/Berlin", "Example/Custom")
        val original = doc(raw)
        assertFalse(original.canShiftSeriesClock())
        val changed = original.render(mapOf("SUMMARY" to "Other"))
        assertEquals(raw.replace(main.getString("title"), "Other"), changed)
        for (fields in listOf(
            mapOf("DTSTART" to "2027-02-05 00:45"), mapOf("DTEND" to "2027-02-05 01:45"),
            mapOf("DTEND" to ""), mapOf("RRULE" to "FREQ=WEEKLY")
        )) assertThrows(IllegalArgumentException::class.java) { original.render(fields) }

        for (broken in listOf(
            raw.replace("DTEND;TZID=Example/Custom", "DTEND;TZID=Example/Other"),
            raw.replace("T013000", "T003000"), raw.replace("T013000", "T017000"),
            raw.replace("DTSTART;TZID=Example/Custom:", "DTSTART;TZID=Example/Custom;VALUE=DATE:")
        )) assertThrows(IllegalArgumentException::class.java) { doc(broken).render(mapOf("SUMMARY" to "Other")) }
    }

    @Test fun deletingTheWholeSeriesUsesItsExactStrongValidatorAndSurfacesAStaleCopy() {
        val login = DavLogin("https://dav.example.test/user/schedule/", "reader", "fixture")
        val report = mutableListOf<Pair<String, String?>>()
        val path = main.getString("uid") + ".ics"
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            assertEquals(login.url + path, request.url.toString())
            report.add(request.method to request.header("If-Match"))
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).message("Fixture")
                .code(if (report.size == 1) 412 else 204).body("".toResponseBody()).build()
        }
        fun delete(version: String) = Dav.delete(login, DavResource(path, version, doc(series())), http)
        assertThrows(IllegalArgumentException::class.java) { delete("W/\"weak\"") }
        assertThrows(DavConflict::class.java) { delete("\"earlier\"") }
        delete("\"latest\"")
        assertEquals(listOf("DELETE" to "\"earlier\"", "DELETE" to "\"latest\""), report)
    }
}
