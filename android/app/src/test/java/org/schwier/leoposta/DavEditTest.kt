package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class DavEditTest {
    @Test fun occurrenceWindowsSkipInvalidDatesAndHonorExceptions() {
        val raw = newDav(DavKind.Event, mapOf("SUMMARY" to "Day", "DTSTART" to "2026-01-31",
            "DTEND" to "2026-02-02", "RRULE" to "FREQ=MONTHLY"))
        val doc = DavDocument(raw.replace("END:VEVENT", "EXDATE;VALUE=DATE:20260331\r\nEND:VEVENT"), DavKind.Event)
        val start = java.time.LocalDate.of(2026, 2, 1)
        assertEquals(listOf("2026-01-31", "2026-05-31"), doc.occurrences(start, start.plusMonths(4)).map { it.toString() })
    }

    @Test fun editsSecondEmailWithoutLosingFirst() {
        val doc = DavDocument(card, DavKind.Contact)
        val changed = doc.render(mapOf("EMAIL#1" to "new@example.test", "TEL#0" to "+12345"))
        val result = DavDocument(changed, DavKind.Contact)
        assertEquals(listOf("a@example.test", "new@example.test"), result.values("EMAIL"))
        assertEquals("+12345", result.field("TEL"))
    }

    @Test fun timedEndAndTimezoneArePreserved() {
        val raw = newDav(DavKind.Event, mapOf("SUMMARY" to "Day", "DTSTART" to "2026-01-31 16:00",
            "DTEND" to "2026-01-31 17:00")).replace("DTSTART:", "DTSTART;TZID=Europe/Berlin:")
        val doc = DavDocument(raw, DavKind.Event)
        assertTrue("DTSTART;TZID=Europe/Berlin:20260131T150000" in doc.render(mapOf("DTSTART" to "2026-01-31 15:00")))
        assertThrows(IllegalArgumentException::class.java) { doc.render(mapOf("DTEND" to "2026-01-31 15:00")) }
    }

    private val base = "https://dav.example.test:8443/user/book/"
    private val card = "BEGIN:VCARD\nVERSION:3.0\nUID:abc\nFN:One\nEMAIL;TYPE=HOME:a@example.test\nEMAIL:b@example.test\nX-OTHER:keep\nEND:VCARD\n"

    @Test fun onlyDirectChildrenAndStrongValidators() {
        assertEquals(base + "1.vcf", Dav.child(base, "/user/book/1.vcf").toString())
        assertEquals(base + "1.vcf", Dav.child(base, "1.vcf").toString())
        for (href in listOf("https://other.example.test/user/book/1.vcf", "https://dav.example.test/user/book/1.vcf",
            "//dav.example.test:8443/user/book/1.vcf", "../x", "/user/book2/x", "a%2fb", "a%252fb",
            "x?y", "x#z", "a/b", "%2e%2e", "/user/book/../book/1.vcf")) {
            assertThrows(IllegalArgumentException::class.java) { Dav.child(base, href) }
        }
        for (etag in listOf("", "*", "W/\"weak\"", "\"a\", \"b\"")) {
            assertThrows(IllegalArgumentException::class.java) { Dav.strong(etag) }
        }
    }

    @Test fun preservesUneditedPropertiesAndEscapesUserText() {
        val record = DavDocument(card, DavKind.Contact)
        val edited = record.render(mapOf("FN" to "Muster, Erika", "EMAIL" to "test@example.test"))
        assertTrue("EMAIL;TYPE=HOME:test@example.test\r\nEMAIL:b@example.test" in edited)
        assertTrue("X-OTHER:keep" in edited)
        assertTrue("FN:Muster\\, Erika" in edited)
        assertThrows(IllegalArgumentException::class.java) { record.render(mapOf("FN" to "Bad\nUID:other")) }
    }

    @Test fun protectsRecurrenceAndNestedAlarm() {
        val event = newDav(DavKind.Event, mapOf("SUMMARY" to "Work", "DTSTART" to "2026-12-29 12:00",
            "DTEND" to "2026-12-29 14:00", "RRULE" to "FREQ=WEEKLY"))
        val raw = event.replace("END:VEVENT", "BEGIN:VALARM\r\nDESCRIPTION:keep\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nEND:VALARM\r\nEND:VEVENT")
        val doc = DavDocument(raw, DavKind.Event)
        assertTrue("DESCRIPTION:keep" in doc.render(mapOf("SUMMARY" to "Other")))
        assertTrue("RRULE:FREQ=WEEKLY" in doc.render(mapOf("SUMMARY" to "Other")))
        assertFalse(DavDocument(raw.replace("END:VCALENDAR", "BEGIN:VEVENT\nRECURRENCE-ID:20261230\nEND:VEVENT\nEND:VCALENDAR"), DavKind.Event).writable)
        assertThrows(IllegalArgumentException::class.java) { doc.render(mapOf("DTSTART" to "20260230")) }
    }

    @Test fun taskDatesAndCompletion() {
        val task = newDav(DavKind.Task, mapOf("SUMMARY" to "Work", "DUE" to "2026-12-29", "STATUS" to "COMPLETED"))
        assertTrue("DUE;VALUE=DATE:20261229" in task)
        assertTrue("STATUS:COMPLETED" in task)
        assertEquals("2026-12-29", DavDocument(task, DavKind.Task).field("DUE"))
    }
}
