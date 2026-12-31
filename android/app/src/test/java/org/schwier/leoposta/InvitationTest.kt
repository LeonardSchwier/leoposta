package org.schwier.leoposta

import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.util.Base64
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

internal fun mailCalendarContract(): JSONObject {
    val root = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/mail-calendar.json") }.first { it.isFile }
    return JSONObject(root.readText())
}

internal fun inviteFixture(
    organizer: String = "host@example.test", guest: String = "guest@example.test",
    method: String = "REQUEST", changes: (String) -> String = { it }
): String {
    val data = mailCalendarContract().getJSONObject("invite")
    val rows = listOf("BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//EN", "METHOD:$method",
        "BEGIN:VEVENT", "UID:" + data.getString("uid"), "SEQUENCE:" + data.getInt("sequence"),
        "DTSTAMP:" + data.getString("stamp"), "DTSTART:" + data.getString("start"), "DTEND:" + data.getString("end"),
        "SUMMARY:" + data.getString("summary"), "LOCATION:" + data.getString("location"), "URL:" + data.getString("join"),
        "ORGANIZER;CN=\"Host, Room\":mailto:$organizer", "ATTENDEE;CN=Guest;RSVP=TRUE:mailto:$guest",
        "ATTENDEE;CN=Third:mailto:other@example.test", "X-EXAMPLE:Private", "END:VEVENT", "END:VCALENDAR", "")
    return changes(rows.joinToString("\r\n"))
}

internal fun inviteMail(
    calendar: String = inviteFixture(), from: String = "host@example.test", header: String = "",
    type: String = "text/calendar; charset=UTF-8; method=REQUEST", attachment: Boolean = false
): ByteArray = buildString {
    append("From: ", from, "\r\nTo: guest@example.test\r\n")
    append("Date: Sat, 2 Jan 2027 09:00:00 +0000\r\nMessage-ID: <update@example.test>\r\n")
    append("Subject: Schedule\r\nMIME-Version: 1.0\r\n")
    if (header.isNotBlank()) append(header, "\r\n")
    append("Content-Type: multipart/alternative; boundary=example\r\n\r\n")
    append("--example\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n12.01.2027 um 14 Uhr.\r\n")
    append("--example\r\nContent-Type: ", type, "\r\n")
    if (attachment) append("Content-Disposition: attachment; filename=meeting.ics\r\n")
    append("Content-Transfer-Encoding: base64\r\n\r\n")
    append(Base64.getMimeEncoder().encodeToString(calendar.toByteArray()))
    append("\r\n--example--\r\n")
}.toByteArray()

internal fun testOrigin(
    address: String = "guest@example.test", folder: String = "INBOX", attributes: List<String> = emptyList(),
    flags: List<String> = emptyList()
) = MailOrigin(address, folder, 41, 12, attributes, flags)

class InvitationTest {
    private val source = testOrigin()
    private val now = Instant.parse("2027-01-03T10:11:12Z")

    @Test fun anInlineAndAttachedInvitationIdentifyTheExactOrganizerAndAttendee() {
        for (attached in listOf(false, true)) {
            val input = inviteMail(attachment = attached)
            val read = Mail.parse(input.inputStream(), source)
            val event = requireNotNull(read.offers?.invitation)
            assertEquals("Weekly planning", event.title)
            assertEquals("host@example.test", event.organizer)
            assertEquals("Room 4", event.location)
            assertEquals("20270210T090000Z", event.start)
            assertEquals("20270210T103000Z", event.end)
            assertEquals("meeting-0915@example.test", event.uid)
            assertEquals(2, event.sequence)
            assertTrue(event.canRespond)
            assertTrue(event.display(ZoneId.of("Europe/Berlin")).contains("10:00"))
            assertEquals("meet.jit.si", event.meeting?.host)
            assertTrue(requireNotNull(read.offers).appointments.isEmpty())
            assertEquals(if (attached) 1 else 0, read.files.size)
            assertNull(Mail.parse(input.inputStream()).offers)
            assertFalse(event.toString().contains("planning"))
        }
        val only = "From: host@example.test\r\nContent-Type: text/calendar; method=REQUEST\r\n\r\n" + inviteFixture()
        assertTrue(Mail.parse(only.byteInputStream(), source).offers?.invitation?.canRespond == true)
        val file = inviteMail(type = "application/octet-stream", attachment = true)
        assertTrue(Mail.parse(file.inputStream(), source).offers?.invitation?.canRespond == true)
    }

    @Test fun allThreeRepliesContainOnlyTheSignedInAttendeeAndTheOriginalIdentity() {
        val calendar = requireNotNull(Mail.parse(inviteMail().inputStream(), source).offers?.invitation)
        val answers = mailCalendarContract().getJSONObject("invite").getJSONArray("answers")
        assertEquals(answers.length(), InviteAnswer.entries.size)
        for (answer in InviteAnswer.entries) {
            assertEquals(answers.getString(answer.ordinal), answer.name)
            val reply = calendar.reply(answer, now)
            val rows = unfoldDav(reply.calendar)
            assertEquals("guest@example.test", reply.from)
            assertEquals("host@example.test", reply.to)
            assertEquals("ATTENDEE;PARTSTAT=${answer.name}:mailto:guest@example.test",
                rows.single { key(it) == "ATTENDEE" })
            assertTrue("ORGANIZER:mailto:host@example.test" in rows)
            assertTrue("DTSTAMP:20270103T101112Z" in rows)
            assertTrue("UID:meeting-0915@example.test" in rows)
            assertTrue("SEQUENCE:2" in rows)
            assertTrue("METHOD:REPLY" in rows)
            assertTrue(rows.none { it.contains("other@") || it.contains("RSVP") || it.contains("Private") })
            assertTrue(reply.calendar.split("\r\n").all { it.toByteArray().size <= 75 })
        }
    }

    @Test fun aCalendarPartDisablesDateGuessingEvenIfItCannotBeProcessed() {
        for (invalid in listOf(
            inviteFixture() + inviteFixture(), inviteFixture().replace("UID:", "UID:other\r\nUID:"),
            inviteFixture().replace("DTEND:", "DTEND:bad\r\nDTEND:"),
            inviteFixture().replace("20270210T090000Z", "20270230T090000Z"),
            inviteFixture().replace("20270210T103000Z", "20270210T083000Z"),
            inviteFixture().replace("SUMMARY:", "RRULE:FREQ=DAILY\r\nSUMMARY:"),
            inviteFixture().replace("UID:", "RECURRENCE-ID:20270210T090000Z\r\nUID:"),
            inviteFixture().replace("guest@", "guest\u0000@"),
            inviteFixture().replace("METHOD:REQUEST", "METHOD:CANCEL"), "x".repeat(262145)
        )) {
            val parsed = Mail.parse(inviteMail(invalid).inputStream(), source)
            assertTrue(parsed.text.contains("14 Uhr"))
            assertNull(parsed.offers)
        }
    }

    @Test fun unrelatedSendersRecipientAliasesAndDuplicateOrganizerFieldsCannotSendReplies() {
        val wrongOrganizer = inviteFixture().replace("ORGANIZER;", "ORGANIZER:mailto:other@example.test\r\nORGANIZER;")
        val duplicate = inviteFixture().replace("other@example.test", "GUEST@example.test")
        val candidates = listOf(
            inviteMail(from = "other@example.test"), inviteMail(header = "From: other@example.test"),
            inviteMail(wrongOrganizer), inviteMail(duplicate), inviteMail(inviteFixture(guest = "alias@example.test")),
            inviteMail(inviteFixture().replace("mailto:host", "mailto:host@example.test?cc=other")),
            inviteMail(inviteFixture().replace("ORGANIZER;", "ORGANIZER;SENT-BY=\"mailto:other@example.test\";"))
        )
        for (input in candidates) {
            val event = Mail.parse(input.inputStream(), source).offers?.invitation
            assertFalse(event?.canRespond == true)
            if (event != null) assertThrows(IllegalArgumentException::class.java) {
                event.reply(InviteAnswer.ACCEPTED, now)
            }
        }
        val alternative = inviteMail(header = "Reply-To: other@example.test")
        val valid = requireNotNull(Mail.parse(alternative.inputStream(), source).offers?.invitation)
        assertEquals("host@example.test", valid.reply(InviteAnswer.ACCEPTED, now).to)
    }

    @Test fun cancelledEventsAndPlainFilesNeverOfferAnAnswer() {
        val cancel = inviteMail(inviteFixture(method = "CANCEL"), type = "text/calendar; method=CANCEL")
        val cancelled = requireNotNull(Mail.parse(cancel.inputStream(), source).offers?.invitation)
        assertTrue(cancelled.cancelled)
        assertFalse(cancelled.canRespond)
        assertNull(cancelled.meeting)
        val plain = inviteFixture().replace("METHOD:REQUEST\r\n", "")
        val published = requireNotNull(Mail.parse(inviteMail(plain, type = "text/calendar").inputStream(), source).offers?.invitation)
        assertFalse(published.canRespond)
        assertFalse(published.cancelled)
        assertThrows(IllegalArgumentException::class.java) { published.reply(InviteAnswer.DECLINED, now) }
    }

    @Test fun noJunkTrashDraftsOrNegativeAuthenticationCanOfferActions() {
        for (origin in listOf(testOrigin(folder = "INBOX.Junk"), testOrigin(folder = "Trash"),
            testOrigin(folder = "Drafts"), testOrigin(attributes = listOf("\\Junk")),
            testOrigin(flags = listOf("\$Junk")), testOrigin(flags = listOf("\\Draft")))) {
            assertNull(Mail.parse(inviteMail().inputStream(), origin).offers)
        }
        for (value in listOf("dmarc=fail", "spf=fail", "spf=fail; dkim=neutral", "dkim=pass; dmarc=fail")) {
            val data = inviteMail(header = "Authentication-Results: mx.example.test; $value")
            assertNull(Mail.parse(data.inputStream(), source).offers)
        }
        val multiple = inviteMail(header = "Authentication-Results: mx.example.test; spf=fail\r\n" +
            "Authentication-Results: example.test; spf=pass; dkim=pass")
        assertNull(Mail.parse(multiple.inputStream(), source).offers)
    }
}
