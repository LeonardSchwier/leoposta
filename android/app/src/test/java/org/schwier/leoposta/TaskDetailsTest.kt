package org.schwier.leoposta

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

internal fun taskSamples(): List<Pair<JSONObject, DavDocument>> {
    val contract = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/task-details.json") }.first { it.isFile }.readText().let(::JSONObject)
    assertEquals(1, contract.getInt("version"))
    val cases = contract.getJSONArray("cases")
    assertTrue(cases.length() >= 5)
    fun date(name: String, value: String) = if (value.length == 8) "$name;VALUE=DATE:$value" else "$name:$value"
    fun text(value: String) = value.replace("\\", "\\\\").replace(",", "\\,").replace(";", "\\;").replace("\n", "\\n")
    return (0 until cases.length()).map { i ->
        val row = cases.getJSONObject(i)
        val lines = mutableListOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO",
            "UID:" + row.getString("uid"), "SUMMARY:" + text(row.getString("summary")))
        if (row.has("notes")) lines.add("DESCRIPTION:" + text(row.getString("notes")))
        lines.add(date("DTSTART", row.getString("start")))
        lines.add(date("DUE", row.getString("due")))
        lines.add("RRULE:" + row.getString("rule"))
        lines.addAll(listOf("STATUS:NEEDS-ACTION", "SEQUENCE:7", "DTSTAMP:20260101T000000Z"))
        val extra = row.getJSONArray("extra")
        for (j in 0 until extra.length()) lines.add(extra.getString(j))
        lines.addAll(listOf("END:VTODO", "END:VCALENDAR"))
        row to DavDocument(fileWire(lines), DavKind.Task)
    }
}

class TaskDetailsTest {
    private fun task(vararg properties: String) = DavDocument(fileWire(
        listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO", "UID:a", "SUMMARY:Test") +
            properties + listOf("END:VTODO", "END:VCALENDAR")
    ), DavKind.Task)

    private val complete = "STATUS" to "COMPLETED"
    private val reopen = "STATUS" to "NEEDS-ACTION"
    private val daily = "RRULE:FREQ=DAILY;COUNT=3"
    private val origin = "DTSTART;VALUE=DATE:20260202"
    private val due = "DUE;VALUE=DATE:20260203"
    private val stamp = Regex("[0-9]{8}T[0-9]{6}Z")
    private fun DavDocument.edit(vararg fields: Pair<String, String>) = DavDocument(render(mapOf(*fields)), DavKind.Task)
    private fun rejects(doc: DavDocument, vararg fields: Pair<String, String>) {
        assertThrows(IllegalArgumentException::class.java) { doc.edit(*fields) }
    }

    @Test fun completingAnOccurrenceOnTheWireMatchesTheSharedLinuxContract() {
        for ((row, doc) in taskSamples()) {
            val changed = doc.edit(complete)
            val label = row.getString("label")
            val final = row.isNull("next")
            assertEquals(label, if (final) "COMPLETED" else "NEEDS-ACTION", changed.field("STATUS"))
            assertEquals(label, if (final) doc.property("DUE") else doc.property("DUE").substringBefore(':') +
                ":" + row.getString("nextDue"), changed.property("DUE"))
            assertEquals(label, if (final) doc.property("DTSTART") else doc.property("DTSTART").substringBefore(':') +
                ":" + row.getString("next"), changed.property("DTSTART"))
            val rule = if (final) doc.field("RRULE") else doc.field("RRULE").substringBefore("COUNT=") +
                "COUNT=" + row.getInt("remaining")
            assertEquals(label, rule, changed.field("RRULE"))
            assertEquals(label, if (final) "100" else "", changed.field("PERCENT-COMPLETE"))
            assertEquals(label, final, stamp.matches(changed.field("COMPLETED")))
            assertEquals("8", changed.field("SEQUENCE"))
            assertTrue(stamp.matches(changed.field("LAST-MODIFIED")))
            assertEquals(changed.field("LAST-MODIFIED"), changed.field("DTSTAMP"))
            for (name in listOf("UID", "SUMMARY", "DESCRIPTION", "PRIORITY", "CATEGORIES", "X-OTHER-COLOR", "EXDATE")) {
                assertEquals(label, doc.property(name), changed.property(name))
            }
            if (label == "Plain weekly task") {
                assertTrue(changed.lines.containsAll(listOf("DESCRIPTION:Leave alarm text alone", "TRIGGER;RELATED=END:-PT15M")))
            } else if (label == "End of month") {
                assertTrue("TRIGGER;VALUE=DATE-TIME:20260331T180000Z" in changed.lines)
            }
        }
    }

    @Test fun editingOnlyNotesPreservesEvenConflictingCompletionMetadata() {
        val imported = task("STATUS:NEEDS-ACTION", "COMPLETED:20260204T160000Z", "PERCENT-COMPLETE:100", "DESCRIPTION:First")
        val fields = taskFormValues(imported, emptyMap()) + ("DESCRIPTION" to "Second")
        val saved = DavDocument(imported.render(fields), DavKind.Task)
        assertEquals("Second", saved.field("DESCRIPTION"))
        assertTrue(taskDone(saved))
        for (key in listOf("COMPLETED", "PERCENT-COMPLETE", "STATUS"))
            assertEquals(imported.property(key), saved.property(key))
        assertFalse("STATUS" in fields)
        assertFalse(taskDone(DavDocument(imported.render(fields + reopen), DavKind.Task)))
        assertFalse("STATUS" in taskFormValues(null, mapOf(taskParentKey to "other")))
    }

    @Test fun finalCompletionAndReopeningUseOneSetOfMetadata() {
        val finished = task("SEQUENCE:1", "STATUS:IN-PROCESS", "PERCENT-COMPLETE:22").edit(complete)
        assertTrue(stamp.matches(finished.field("COMPLETED")))
        assertEquals("100", finished.values("PERCENT-COMPLETE").single())
        val open = finished.edit(reopen)
        assertEquals("3", open.field("SEQUENCE"))
        assertEquals("NEEDS-ACTION", open.field("STATUS"))
        for (name in listOf("COMPLETED", "PERCENT-COMPLETE")) assertTrue(open.values(name).isEmpty())
        val active = task(origin, due, daily, "STATUS:IN-PROCESS", "PERCENT-COMPLETE:40")
        assertEquals("", active.edit(complete).field("PERCENT-COMPLETE"))
        val last = task(origin, "RRULE:FREQ=DAILY;COUNT=1").edit(complete)
        val renamed = last.edit(complete, "SUMMARY" to "Renamed")
        assertEquals(last.field("COMPLETED"), renamed.field("COMPLETED"))
        assertEquals(origin, renamed.property("DTSTART"))
    }

    @Test fun repeatedDateOnlyTaskFromLinuxCanAdvanceTwice() {
        val raw = newDav(DavKind.Task, mapOf("SUMMARY" to "Work", "DUE" to "2026-02-02", "RRULE" to "FREQ=WEEKLY"))
        val saved = DavDocument(raw, DavKind.Task)
        assertEquals(origin, saved.property("DTSTART"))
        assertEquals("NEEDS-ACTION", saved.field("STATUS"))
        assertTrue(stamp.matches(saved.field("CREATED")))
        val changed = saved.edit(complete).edit(complete)
        assertEquals("2026-02-16", changed.field("DUE"))
        assertEquals(changed.field("DUE"), changed.field("DTSTART"))
        assertEquals("NEEDS-ACTION", changed.field("STATUS"))
        val imported = task(due, daily).edit(complete)
        assertEquals("2026-02-04", imported.field("DUE"))
        assertEquals(imported.field("DUE"), imported.field("DTSTART"))
    }

    @Test fun movingDatesKeepsTheZoneDurationAndDistance() {
        val zone = "TZID=Europe/Berlin"
        val zoned = task("DTSTART;$zone:20260328T090000", "DUE;$zone:20260328T101500", daily)
        val moved = zoned.edit(complete)
        assertEquals("DTSTART;$zone:20260329T090000", moved.property("DTSTART"))
        assertEquals("DUE;$zone:20260329T101500", moved.property("DUE"))
        val manual = moved.edit("DUE" to "2026-03-30 11:15")
        assertEquals("DTSTART;$zone:20260330T100000", manual.property("DTSTART"))
        assertEquals("DUE;$zone:20260330T111500", manual.property("DUE"))
        val length = task("DTSTART:20260202T111000Z", "DURATION:PT35M", daily).edit(complete)
        assertEquals("2026-02-03 11:10:00Z", length.field("DTSTART"))
        assertEquals("PT35M", length.field("DURATION"))
        assertEquals("", length.property("DUE"))
        rejects(length, "DUE" to "2026-02-03 11:50:00Z")
    }

    @Test fun advancedRulesAllowTextChangesButNeverSilentCompletionOrLoss() {
        val custom = task(origin, due, "RRULE:FREQ=DAILY;BYHOUR=10", "DESCRIPTION;LANGUAGE=de:Oben",
            "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER;RELATED=END:-PT15M", "DESCRIPTION:Innen", "END:VALARM")
        val edited = custom.edit("DESCRIPTION" to "Zeit, Geld; Kosten\nMorgen", "RRULE" to custom.field("RRULE"))
        assertTrue("DESCRIPTION;LANGUAGE=de:Zeit\\, Geld\\; Kosten\\nMorgen" in edited.lines)
        assertTrue("DESCRIPTION:Innen" in edited.lines)
        assertEquals(custom.property("RRULE"), edited.property("RRULE"))
        rejects(custom, complete)
        rejects(task(origin, due, daily), complete, "DUE" to "2026-02-09")
        rejects(task(origin, due, daily), complete, "RRULE" to "")
        rejects(task(origin, due, "RDATE;VALUE=DATE:20260210"), complete)
        rejects(task(origin, due, daily, "RDATE;VALUE=DATE:20260210"), "RRULE" to "")
        rejects(task(origin), "DUE" to "2026-01-30")
        rejects(task(), "RRULE" to "FREQ=DAILY")
        rejects(task(origin), "RRULE" to "FREQ=WEEKLY;BYDAY=TU")
    }

    @Test fun duplicateFieldsInvalidDatesAndUnsafeSequencesAreRefused() {
        for (extra in listOf("UID:other", "STATUS:CANCELLED", "SEQUENCE:99", "DUE;VALUE=DATE:20260204",
            "SUMMARY:Other", "COMPLETED:20260101T000000Z\nCOMPLETED:20260102T000000Z")) {
            rejects(task("STATUS:NEEDS-ACTION", "SEQUENCE:1", due, extra), complete)
        }
        for (value in listOf("-1", "2147483647", "10000000000", "1.5", ""))
            rejects(task("SEQUENCE:$value"), complete)
        for (value in listOf("2026-02-29", "2026-04-00", "2026-02-10 26:00", "2026-03-03\nSTATUS:COMPLETED"))
            rejects(task(), "DUE" to value)
        rejects(task(), "STATUS" to "DONE")
        rejects(task(), "UID" to "other")
        rejects(task(), "SUMMARY" to "title\r\nSTATUS:COMPLETED")
    }

    @Test fun endRemindersAreExplicitAndAdvancedAlarmsStayUntouched() {
        val reminder = "TASK-REMINDER"
        val simple = task(due).edit(reminder to "30")
        assertTrue("TRIGGER;RELATED=END:-PT30M" in simple.lines)
        val now = simple.edit(reminder to "0")
        assertTrue("TRIGGER;RELATED=END:PT0M" in now.lines)
        assertEquals(1, now.lines.count { it == "BEGIN:VALARM" })
        assertFalse("BEGIN:VALARM" in now.edit(reminder to "").lines)
        rejects(task(), reminder to "15")
        for (value in listOf("5\n", "-1", "3.5", "525601", "999999999999999999")) rejects(task(due), reminder to value)
        for (trigger in listOf("TRIGGER:PT1H", "TRIGGER;VALUE=DATE-TIME:20260131T180000Z", "TRIGGER:not-a-date")) {
            val complex = task(origin, due, daily, "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Local",
                trigger, "X-COLOR:BLUE", "END:VALARM")
            assertTrue(trigger in complex.edit("SUMMARY" to "Two").lines)
            rejects(complex, reminder to "5")
            if ("not-a-date" in trigger) rejects(complex, complete)
        }
        val weekly = taskSamples().first().second
        assertTrue("DESCRIPTION:Leave alarm text alone" in weekly.edit(reminder to "10").lines)
        rejects(weekly, "DUE" to "")
    }

    @Test fun textParametersAndCustomDueParametersSurviveEdits() {
        val notes = "DESCRIPTION;ALTREP=\"cid:notes@example.test\";LANGUAGE=de:"
        val custom = "DUE;VALUE=DATE;X-COLOR=GREEN:"
        val doc = task(notes + "First\\, last", custom + "20260203")
        val edited = doc.edit("DESCRIPTION" to "Part, two", "DUE" to "2026-02-04")
        assertEquals("First, last", doc.field("DESCRIPTION"))
        assertEquals(notes + "Part\\, two", edited.property("DESCRIPTION"))
        assertEquals(custom + "20260204", edited.property("DUE"))
        val time = "DUE;X-APP=one;VALUE=DATE-TIME:"
        assertEquals(time + "20260204T090000Z",
            task(time + "20260203T090000Z").edit("DUE" to "2026-02-04 09:00Z").property("DUE"))
    }

    @Test fun disablingTheLinuxRepeatDropsOnlyTheSyntheticStart() {
        val same = "DUE;VALUE=DATE:20260202"
        val disabled = task(origin, same, daily).edit("RRULE" to "")
        assertEquals(same, disabled.property("DUE"))
        assertEquals("", disabled.property("DTSTART"))
        assertEquals("", disabled.property("RRULE"))
        assertEquals(origin, task(origin, due, daily).edit("RRULE" to "").property("DTSTART"))
        rejects(task(origin, same, daily, "BEGIN:VALARM", "ACTION:DISPLAY", "TRIGGER:-PT15M", "DESCRIPTION:X",
            "END:VALARM"), "RRULE" to "")
        rejects(task("DTSTART;VALUE=DATE;X-APP=preserve:20260202", same, daily), "RRULE" to "")
    }

    @Test fun absoluteReminderInAZoneTracksElapsedTimeOverASpringClockChange() {
        val doc = task("DTSTART;TZID=Europe/Berlin:20260328T090000", "DUE;TZID=Europe/Berlin:20260328T100000",
            daily, "BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Notify",
            "TRIGGER;VALUE=DATE-TIME:20260328T073000Z", "END:VALARM")
        assertTrue("TRIGGER;VALUE=DATE-TIME:20260329T063000Z" in doc.edit(complete).lines)
    }

    @Test fun aStepGetsItsOwnIdentityAndNeverReparentsAnExistingTask() {
        val parent = "task,part;next"
        val step = DavDocument(newDav(DavKind.Task, mapOf("SUMMARY" to "Leaf", "TASK-PARENT" to parent)), DavKind.Task)
        assertNotEquals(parent, step.field("UID"))
        assertEquals("RELATED-TO;RELTYPE=PARENT:task\\,part\\;next", step.property("RELATED-TO"))
        assertEquals(parent, step.field("RELATED-TO"))
        rejects(step, "TASK-PARENT" to "other")
        rejects(task(), "TASK-PARENT" to "other")
        for (name in listOf("", " ", "a\r\nSTATUS:COMPLETED", "a".repeat(1025))) {
            assertThrows(IllegalArgumentException::class.java) {
                newDav(DavKind.Task, mapOf("TASK-PARENT" to name, "SUMMARY" to "Leaf"))
            }
        }
    }
}
