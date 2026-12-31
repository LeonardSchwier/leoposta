package org.schwier.leoposta

import java.time.Instant
import java.time.ZoneId
import org.junit.Assert.*
import org.junit.Test

class MailOfferBoundaryTest {
    private val source = testOrigin()
    private fun offer(raw: ByteArray) = Mail.parse(raw.inputStream(), source).offers?.invitation

    @Test fun anAmbiguousCalendarHeaderOrOrganizerNeverChoosesAnAddressForTheUser() {
        val headers = listOf("text/calendar; method=CANCEL; method=REQUEST",
            "text/calendar; charset=iso-8859-1; charset=UTF-8; method=REQUEST",
            "text/calendar; method=REQUEST\r\nContent-Type: text/calendar; method=CANCEL",
            "text/calendar; method=REQUEST; method*=us-ascii''CANCEL")
        for (type in headers) assertNull(type, offer(inviteMail(type = type)))
        for (parameter in listOf(" SENT-BY =\"mailto:other@example.test\"", " DELEGATED-TO=\"mailto:other@example.test\"",
            "SCHEDULE-AGENT=SERVER", "CN=First;CN=Second", "MEMBER=\"mailto:other@example.test\"")) {
            val value = inviteFixture().replace("ORGANIZER;", "ORGANIZER;$parameter;")
            assertFalse(parameter, offer(inviteMail(value))?.canRespond == true)
        }
    }

    @Test fun malformedDatesAndEscapedCalendarTextNeverIntroduceOtherProperties() {
        val allDay = inviteFixture {
            it.replace("DTSTART:20270210T090000Z", "DTSTART;VALUE=DATE:20270210")
                .replace("DTEND:20270210T103000Z", "DTEND;VALUE=DATE:20270213")
                .replace("SUMMARY:Weekly planning", "SUMMARY:Weekly\\nATTENDEE:example")
        }
        val display = requireNotNull(offer(inviteMail(allDay)))
        val local = display.display(ZoneId.of("Europe/Berlin"))
        assertTrue(local.contains("10.02.2027") && local.contains("12.02.2027"))
        val text = MailEvent.of(display).wire(Instant.parse("2027-01-03T10:11:12Z"))
        assertTrue(text.contains("DTSTART;VALUE=DATE:20270210"))
        assertTrue(text.contains("DTEND;VALUE=DATE:20270213"))
        assertTrue(unfoldDav(text).none { it.startsWith("ATTENDEE:") })
        for (time in listOf("DTSTART;TZID=Planet/Moon:20270210T090000",
            "DTSTART;TZID=Europe/Berlin:20270328T023000", "DTSTART;TZID=Europe/Berlin:20271031T023000",
            "DTSTART;TZID=Europe/Berlin;VALUE=DATE:20270210", "DTSTART;TZID=Europe/Berlin:20270210T090000Z")) {
            assertNull(offer(inviteMail(inviteFixture().replace("DTSTART:20270210T090000Z", time))))
        }
    }

    @Test fun anEventWithCustomRulesForAKnownZoneIsNotSilentlyReinterpreted() {
        val zone = listOf("BEGIN:VTIMEZONE", "TZID:Europe/Berlin", "BEGIN:STANDARD",
            "DTSTART:20000101T000000", "TZOFFSETFROM:+0445", "TZOFFSETTO:+0445", "END:STANDARD", "END:VTIMEZONE")
        val raw = inviteFixture().replace("BEGIN:VEVENT", (zone + "BEGIN:VEVENT").joinToString("\r\n"))
            .replace("DTSTART:20270210T090000Z", "DTSTART;TZID=Europe/Berlin:20270210T090000")
            .replace("DTEND:20270210T103000Z", "DTEND;TZID=Europe/Berlin:20270210T103000")
        assertNull(offer(inviteMail(raw)))
        val approved = raw.replace(zone.joinToString("\r\n", postfix = "\r\n"), "")
        assertEquals("20270210T080000Z", requireNotNull(offer(inviteMail(approved))).start)
    }

    @Test fun matchingEmbeddedObservancesMustAgreeAtBothEndsOfTheEvent() {
        val fields = listOf("BEGIN:VTIMEZONE", "TZID:Europe/Berlin",
            "BEGIN:STANDARD", "DTSTART:19701025T030000", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100",
            "RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU", "END:STANDARD",
            "BEGIN:DAYLIGHT", "DTSTART:19700329T020000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200",
            "RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU", "END:DAYLIGHT", "END:VTIMEZONE")
        val raw = inviteFixture().replace("BEGIN:VEVENT", (fields + "BEGIN:VEVENT").joinToString("\r\n"))
            .replace("DTSTART:20270210T090000Z", "DTSTART;TZID=Europe/Berlin:20270328T013000")
            .replace("DTEND:20270210T103000Z", "DTEND;TZID=Europe/Berlin:20270328T033000")
        val event = requireNotNull(offer(inviteMail(raw)))
        assertEquals("20270328T003000Z", event.start)
        assertEquals("20270328T013000Z", event.end)
        assertNull(offer(inviteMail(raw.replace("TZOFFSETTO:+0200", "TZOFFSETTO:+0300"))))
        assertNull(offer(inviteMail(raw.replace("DAYLIGHT", "STANDARD").replace("BYMONTH=3", "BYMONTH=4"))))
        assertNull(offer(inviteMail(raw.replace("BYMONTH=3", "BYMONTH=3;BYMONTH=4"))))
        assertNull(offer(inviteMail(raw.replace("BYMONTH=3", "BYMONTH=3;COUNT=999999999"))))
        assertNull(offer(inviteMail(raw.replace("BYMONTH=3", "BYMONTH=3;UNTIL=20100328T010000Z"))))
    }

    @Test fun fallingBackAfterParsingUsesOnlyTheSavedBytesAndDropsTheLiveInvitation() {
        val raw = inviteMail()
        val live = Mail.parse(raw.inputStream(), source)
        assertTrue(live.offers?.invitation?.canRespond == true)
        val online = Snapshot(raw, false).parsedMessage(live)
        assertFalse(online.cached)
        assertSame(live, online.value)
        val saved = raw.decodeToString().replace("12.01.2027 um 14 Uhr.", "Saved meeting.").toByteArray()
        val offline = Snapshot(saved, true).parsedMessage(live)
        assertTrue(offline.cached)
        assertNull(offline.value.offers)
        assertTrue(offline.value.text.contains("Saved meeting."))
        assertNull(Snapshot(raw, false).parsedMessage(null).value.offers)
    }

    @Test fun changingFolderAccountOrUidDoesNotReuseALiveOffer() {
        val raw = inviteMail()
        val offers = requireNotNull(Mail.parse(raw.inputStream(), source).offers)
        val account = Account("guest@example.test", "pass", "imap.example.test", "smtp.example.test")
        val letter = Letter(source.letterId, "host@example.test", "Subject", 100, true, false)
        assertTrue(offers.matches(account, "INBOX", letter))
        assertFalse(offers.matches(account.copy(email = "other@example.test"), "INBOX", letter))
        assertFalse(offers.matches(account, "Archive", letter))
        assertFalse(offers.matches(account, "INBOX", letter.copy(uid = Mail.identity(42, 12))))
    }
}
