package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class TaskRecurrenceTest {
    private fun task(vararg properties: String) = DavDocument(
        (listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO") + properties + listOf("END:VTODO", "END:VCALENDAR"))
            .joinToString("\r\n", postfix = "\r\n"), DavKind.Task
    )

    private fun advance(rule: String, vararg fields: String) =
        nextTaskDate(task("UID:test", "SUMMARY:Test", "RRULE:$rule", *fields))

    @Test fun sharedTaskDetailsContract() {
        for ((row, doc) in taskSamples()) {
            val result = nextTaskDate(doc)
            val label = row.getString("label")
            if (row.isNull("next")) {
                assertNull(label, result)
                assertEquals(0, row.getInt("remaining"))
            } else {
                assertEquals(label, row.getString("next"), result?.start)
                assertEquals(label, row.getString("nextDue"), result?.due)
                assertEquals(label, row.getInt("remaining"), result?.remaining)
            }
        }
    }

    @Test fun weeklyIntervalsUseMondayAndConsumeExcludedDays() {
        val start = "DTSTART;VALUE=DATE:20260206"
        val rule = "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE,FR;COUNT=5"
        val excluded = "EXDATE;VALUE=DATE:20260216,20260218"
        assertEquals("20260216", advance(rule, start)?.start)
        assertEquals(TaskAdvance("20260220", null, 2, 14 * 86400L), advance(rule, start, excluded))
        assertNull(advance(rule.replace("COUNT=5", "COUNT=3"), start, excluded))
    }

    @Test fun linuxDateOnlyAnchorCanAdvance() {
        val fields = arrayOf("DTSTART;VALUE=DATE:20260202", "DUE;VALUE=DATE:20260202")
        assertEquals(TaskAdvance("20260209", "20260209", null, 604800), advance("FREQ=WEEKLY", *fields))
    }

    @Test fun dueOnlyAndStartWithDurationKeepTheirShape() {
        assertEquals(TaskAdvance("20260204", "20260204", null, 172800),
            advance("FREQ=DAILY;INTERVAL=2", "DUE;VALUE=DATE:20260202"))
        assertEquals(TaskAdvance("20260203T100000", null, null, 86400),
            advance("FREQ=DAILY", "DTSTART:20260202T100000", "DURATION:PT30M"))
        assertEquals("20260209", advance("FREQ=WEEKLY", "DTSTART;VALUE=DATE:20260202", "DURATION:P1W")?.start)
        assertFalse(TaskAdvance("20260209", null, 3, 86400).toString().contains("20260209"))
    }

    @Test fun untilIsInclusiveInTheOriginalTimeBase() {
        val date = "DTSTART;VALUE=DATE:20260202"
        assertEquals("20260203", advance("FREQ=DAILY;UNTIL=20260203", date)?.start)
        assertNull(advance("FREQ=DAILY;UNTIL=20260202", date))
        val time = "DTSTART;TZID=Europe/Berlin:20260328T090000"
        val due = "DUE;TZID=Europe/Berlin:20260328T104500"
        assertEquals(TaskAdvance("20260329T090000", "20260329T104500", null, 86400),
            advance("FREQ=DAILY;UNTIL=20260329T070000Z", time, due))
        assertNull(advance("FREQ=DAILY;UNTIL=20260329T065959Z", time, due))
    }

    @Test fun missingWallTimesAreSkippedWithoutConsumingCount() {
        val time = "DTSTART;TZID=Europe/Berlin:20260328T023000"
        assertEquals(TaskAdvance("20260330T023000", null, 1, 172800), advance("FREQ=DAILY;COUNT=2", time))
        val skipped = "EXDATE;TZID=Europe/Berlin:20260330T023000"
        assertNull(advance("FREQ=DAILY;COUNT=2", time, skipped))
        assertEquals("20260331T023000", advance("FREQ=DAILY;COUNT=3", time, skipped)?.start)
    }

    @Test fun unsafeRulesNeverImplyCompletion() {
        for (rule in listOf("FREQ=HOURLY", "FREQ=DAILY;BYDAY=MO", "FREQ=WEEKLY;BYDAY=1MO", "FREQ=WEEKLY;BYDAY=TU",
            "FREQ=MONTHLY;BYMONTHDAY=1", "FREQ=DAILY;COUNT=0", "FREQ=DAILY;COUNT=2;UNTIL=20260205",
            "FREQ=DAILY;FREQ=WEEKLY", "FREQ=DAILY;INTERVAL=0", "FREQ=DAILY;INTERVAL=999999999999999999",
            "FREQ=YEARLY;INTERVAL=999", "FREQ=DAILY;UNTIL=20260230", "FREQ=DAILY;UNTIL=20260203T120000Z")) {
            assertThrows(rule, IllegalArgumentException::class.java) { advance(rule, "DTSTART;VALUE=DATE:20260202") }
        }
    }

    @Test fun ambiguousFieldsAndOverridesAreRejected() {
        val start = "DTSTART;VALUE=DATE:20260202"
        for (extra in listOf(start, "DUE:20260203T120000", "DUE;VALUE=DATE:20260131",
            "RDATE;VALUE=DATE:20260204", "EXRULE:FREQ=DAILY", "RECURRENCE-ID;VALUE=DATE:20260202",
            "RRULE:FREQ=YEARLY", "EXDATE;VALUE=DATE:20260231", "DURATION:PT30M", "DURATION:P0D",
            "DURATION:-P1D", "DURATION:P4M", "END:VTODO\nBEGIN:VTODO\nUID:other")) {
            assertThrows(extra, IllegalArgumentException::class.java) { advance("FREQ=DAILY", start, extra) }
        }
        assertThrows(IllegalArgumentException::class.java) { advance("FREQ=DAILY") }
        assertThrows(IllegalArgumentException::class.java) {
            advance("FREQ=DAILY", start, "DUE;VALUE=DATE:20260203", "DURATION:P1D")
        }
    }

    @Test fun invalidDatesAndIncompatibleZonesAreRejected() {
        for (field in listOf("DTSTART;TZID=Unknown/Region:20260202T090000", "DTSTART;TZID=Europe/Berlin:20260329T023000",
            "DTSTART;VALUE=DATE:20260230", "DTSTART:20260202T246000Z", "DTSTART;TZID=Europe/Berlin:20260202T090000Z",
            "DTSTART:99991231T090000Z")) {
            assertThrows(field, IllegalArgumentException::class.java) { advance("FREQ=DAILY", field) }
        }
        for (due in listOf("DUE:20260328T110000Z", "DUE:20260328T110000", "DUE;TZID=Europe/Paris:20260328T110000",
            "DUE;TZID=Europe/Berlin:20260329T023000", "EXDATE;VALUE=DATE:20260329")) {
            assertThrows(due, IllegalArgumentException::class.java) {
                advance("FREQ=DAILY", "DTSTART;TZID=Europe/Berlin:20260328T090000", due)
            }
        }
    }
}
