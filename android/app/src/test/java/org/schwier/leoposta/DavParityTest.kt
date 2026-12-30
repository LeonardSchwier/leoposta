package org.schwier.leoposta

import java.time.LocalDate
import org.junit.Assert.*
import org.junit.Test

class DavParityTest {
    @Test fun changingMasterPreservesDetachedDatesAndSupportsBoundedWeeklyRules() {
        val original = first.plusDays(2)
        val revised = document().changeOccurrence(original, mapOf("SUMMARY" to "Exception"))
        val updated = document(revised).renderSeries(mapOf("SUMMARY" to "Master"))
        assertEquals("Master", document(updated).field("SUMMARY"))
        assertEquals("Exception", document(updated).instance(original).field("SUMMARY"))
        val bounded = newDav(DavKind.Event, mapOf("SUMMARY" to "Weekly", "DTSTART" to "2026-12-01",
            "RRULE" to "FREQ=WEEKLY;INTERVAL=2;BYDAY=TU,TH;COUNT=4"))
        assertEquals(listOf(1,3,15,17), document(bounded).occurrences(first, first.plusMonths(1)).map { it.dayOfMonth })
        val yearly = newDav(DavKind.Event, mapOf("SUMMARY" to "Until", "DTSTART" to "2026-12-01",
            "RRULE" to "FREQ=YEARLY;UNTIL=20271201"))
        assertEquals(2, document(yearly).occurrences(first, first.plusYears(8)).size)
        assertThrows(IllegalArgumentException::class.java) {
            document(bounded).render(mapOf("RRULE" to "FREQ=DAILY;COUNT=1;UNTIL=20261201"))
        }
    }

    @Test fun participantSuggestionsSearchAcrossMailboxesAndDoNotIncludeTheOwner() {
        val msg = Letter(12, "Erika Muster <erika@example.test>", "Meet", 1, false, false,
            to = "own@example.test", cc = "andrea@example.test")
        val all = suggestedContacts(listOf(msg, msg), "example.test", "own@example.test")
        assertEquals(listOf("erika@example.test", "andrea@example.test"), all.map { it.email })
        assertEquals("erika@example.test", suggestedContacts(listOf(msg), "muster", "").single().email)
        val card = DavDocument(newDav(DavKind.Contact, mapOf("FN" to "Erika Muster", "TEL" to "+49 111-222")), DavKind.Contact)
        assertTrue(card.matchesContact("MUSTER 111222"))
    }

    @Test fun privateFeedsAndStaleCollectionReadsAreRejected() {
        for (address in listOf("127.0.0.1", "10.0.0.1", "192.168.10.2", "::1", "fe80::1", "fc00::1")) {
            assertFalse(publicFeedAddress(java.net.InetAddress.getByName(address)))
        }
        assertTrue(subscriptionDue(-1, 200))
        assertTrue(subscriptionDue(200, 1))
    }

    private val first = LocalDate.of(2026, 12, 1)
    private val fields = mapOf("SUMMARY" to "Day", "DTSTART" to "2026-12-01 11:00",
        "DTEND" to "2026-12-01 12:00", "RRULE" to "FREQ=DAILY")
    private val series = newDav(DavKind.Event, fields).replace("DTSTART:", "DTSTART;TZID=Europe/Berlin:")
        .replace("DTEND:", "DTEND;TZID=Europe/Berlin:").replace("FREQ=DAILY", "FREQ=DAILY;COUNT=4")
        .replace("END:VEVENT", "BEGIN:VALARM\r\nACTION:DISPLAY\r\nTRIGGER:-PT15M\r\nDESCRIPTION:keep\r\nEND:VALARM\r\nEND:VEVENT")
    private fun document(text: String = series) = DavDocument(text, DavKind.Event)

    @Test fun changingAndRemovingOneDateKeepsSeriesAndAlarm() {
        val date = first.plusDays(2)
        val edited = document().changeOccurrence(date, mapOf("SUMMARY" to "Other", "DTSTART" to "2026-12-10 10:00",
            "DTEND" to "2026-12-10 11:00"))
        assertTrue("RECURRENCE-ID;TZID=Europe/Berlin:20261203T110000" in edited)
        assertTrue("RRULE:FREQ=DAILY;COUNT=4" in edited)
        val doc = document(edited)
        assertEquals(listOf(1, 2, 4, 10), doc.occurrences(first, first.plusMonths(1)).map { it.dayOfMonth })
        assertEquals("Other", doc.instance(date).field("SUMMARY"))
        assertTrue("DESCRIPTION:keep" in doc.instance(date).raw)
        val updated = doc.changeOccurrence(date, mapOf("SUMMARY" to "Third"))
        assertEquals(1, Regex("RECURRENCE-ID").findAll(updated).count())
        val deleted = document(updated).changeOccurrence(date, null)
        assertTrue("EXDATE;TZID=Europe/Berlin:20261203T110000" in deleted)
        assertEquals(listOf(1, 2, 4), document(deleted).occurrences(first, first.plusMonths(1)).map { it.dayOfMonth })
        assertThrows(IllegalArgumentException::class.java) { document(deleted).changeOccurrence(date, null) }
    }

    @Test fun skipsInvalidDayBeforeCountingAndHandlesWeekdays() {
        val raw = newDav(DavKind.Event, mapOf("SUMMARY" to "Monthly", "DTSTART" to "2026-01-31", "RRULE" to "FREQ=MONTHLY"))
            .replace("FREQ=MONTHLY", "FREQ=MONTHLY;COUNT=3")
        assertEquals(listOf(1,3,5), document(raw).occurrences(first.withMonth(1), first).map { it.monthValue })
        val weekly = document(series.replace("FREQ=DAILY;COUNT=4", "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=3"))
        assertEquals(listOf(1,3,8), weekly.occurrences(first, first.plusWeeks(3)).map { it.dayOfMonth })
    }

    @Test fun meetingTargetsAreExplicitHttpsOnly() {
        val meeting = newDav(DavKind.Event, fields + ("DESCRIPTION" to "Dial in: <https://meet.example.test/room>"))
        assertTrue(document(meeting).meetingLinks().isEmpty())
        val host = "meet." + "google.com"
        val link = "https://$host/abc-defg-hij"
        val confirmed = document(meeting.replace("https://meet.example.test/room", link))
        assertEquals(link, confirmed.meetingLinks().single().toString())
        assertTrue(document(confirmed.raw.replace(host, "$host.example.test")).meetingLinks().isEmpty())
        assertTrue(document(confirmed.raw.replace("https:", "http:")).meetingLinks().isEmpty())
        assertTrue(document(confirmed.raw.replace("END:VEVENT", "STATUS:CANCELLED\nEND:VEVENT")).meetingLinks().isEmpty())
    }

    @Test fun duplicatePreviewPreservesCustomPropertiesAndRejectsCrossTypeMerge() {
        fun card(id: String, data: String) = DavDocument("BEGIN:VCARD\nVERSION:3.0\nUID:$id\nFN:One\n$data\nEND:VCARD\n", DavKind.Contact)
        val first = card("one", "EMAIL:one@example.test\nTEL:111\nNOTE:first")
        val second = card("two", "EMAIL;TYPE=HOME:one@example.test\nEMAIL:two@example.test\nNOTE:second\nX-OTHER:keep")
        val merged = DavDocument(first.mergedCard(second), DavKind.Contact)
        assertEquals("one", merged.field("UID"))
        assertEquals(listOf("one@example.test", "two@example.test"), merged.values("EMAIL"))
        assertEquals("111", merged.field("TEL"))
        assertTrue("X-OTHER:keep" in merged.raw)
        assertTrue("second" in merged.field("NOTE") && "first" in merged.field("NOTE"))
        val third = card("three", "EMAIL:third@example.test")
        val groups = duplicatePairs(listOf(first, second, third))
        assertEquals(1, groups.count { it.strong })
        assertEquals(2, groups.count { !it.strong })
        assertThrows(IllegalArgumentException::class.java) { first.mergedCard(document()) }
    }

    @Test fun publicSubscriptionsHaveBoundsAndSeparateRecurrencesByUid() {
        assertEquals("https://calendar.example.test/list.ics", subscriptionUrl("webcal://calendar.example.test/list.ics").toString())
        for (invalid in listOf("https://user@example.test/", "file:///calendar", "http://example.test/")) {
            assertThrows(IllegalArgumentException::class.java) { subscriptionUrl(invalid) }
        }
        val text = series.replace("END:VCALENDAR", "BEGIN:VEVENT\nUID:other\nSUMMARY:Other\nDTSTART:20261203\nEND:VEVENT\nEND:VCALENDAR")
        assertEquals(listOf("Day", "Other"), subscribedEvents(text).map { it.field("SUMMARY") })
        assertThrows(IllegalArgumentException::class.java) { subscribedEvents("x".repeat(2_100_000)) }
        assertFalse(subscriptionDue(100L, 3_600_099L))
        assertTrue(subscriptionDue(100L, 3_600_101L))
    }

    @Test fun recurrenceUsesTheFirstInstantWhenClocksGoBack() {
        val text = series.replace("20261201T110000", "20261023T023000")
            .replace("20261201T120000", "20261023T024500")
            .replace("COUNT=4", "UNTIL=20261025T011500Z")
        val start = LocalDate.of(2026, 10, 23)
        assertEquals(listOf(23, 24, 25), document(text).occurrences(start, start.plusWeeks(1)).map { it.dayOfMonth })
    }

    @Test fun recurrenceRespectsTheExactInclusiveCutoffInTheEventZone() {
        fun dates(start: String, cutoff: String): List<Int> {
            val text = series.replace("DTSTART;TZID=Europe/Berlin:20261201T110000", "DTSTART$start")
                .replace("COUNT=4", "UNTIL=$cutoff")
            return document(text).occurrences(first, first.plusWeeks(1)).map { it.dayOfMonth }
        }
        assertEquals(listOf(1, 2), dates(":20261201T090000Z", "20261203T080000Z"))
        assertEquals(listOf(1, 2, 3), dates(":20261201T090000Z", "20261203T090000Z"))
        assertEquals(listOf(1, 2), dates(";TZID=Europe/Berlin:20261201T110000", "20261203T095959Z"))
        assertEquals(listOf(1, 2, 3), dates(";TZID=Europe/Berlin:20261201T110000", "20261203T100000Z"))
        assertEquals(listOf(1, 2), dates(":20261201T090000", "20261203T085959"))
    }
}
