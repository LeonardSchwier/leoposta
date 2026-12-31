package org.schwier.leoposta

import java.io.IOException
import java.time.Instant
import java.util.concurrent.CancellationException
import okhttp3.Request
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test

class InviteCalendarTest {
    private val now = Instant.parse("2027-01-03T10:11:12Z")
    private val login = DavLogin("https://dav.example.test/default/", "user", "password")
    private var entries = emptyList<DavResource>()
    private var reads = 0
    private val writes = mutableListOf<Request>()
    private fun book(loseReceipt: Boolean = false) = InviteCalendar(login, { reads++; entries }) { request ->
        writes.add(request)
        entries = if (request.method == "DELETE") emptyList() else listOf(resource(request.text(), request.url.encodedPath))
        if (loseReceipt) throw IOException()
    }
    private fun Request.text() = Buffer().let { sink -> requireNotNull(body).writeTo(sink); sink.readUtf8() }
    private fun resource(raw: String, path: String, tag: String = "\"v1\"") =
        DavResource(path, tag, DavDocument(raw, DavKind.Event))

    private fun event(
        method: String = "REQUEST", from: String = "host@example.test", change: (String) -> String = { it }
    ): MailEvent {
        val raw = inviteFixture(organizer = from, method = method, changes = change)
        return MailEvent.of(Invitation.read(raw.toByteArray(), method, from, "guest@example.test"))
    }

    private fun create(item: MailEvent = event()) {
        val client = book()
        val offer = client.preview(item, false) {}
        assertEquals(MailChange.Add, offer.change)
        assertTrue(writes.isEmpty())
        client.commit(offer, now) {}
        assertThrows(IllegalStateException::class.java) { client.commit(offer, now) {} }
        assertEquals(1, writes.size)
    }

    @Test fun anInvitationBecomesAPersonalCopyNotAServerSideSchedulingRequest() {
        create()
        val request = writes.single()
        assertTrue(request.url.encodedPath.startsWith("/default/"))
        assertTrue(request.url.encodedPath.endsWith(".ics"))
        assertFalse(request.url.encodedPath.contains("meeting"))
        assertEquals("PUT", request.method)
        assertEquals("*", request.header("If-None-Match"))
        assertNull(request.header("If-Match"))
        assertTrue(requireNotNull(request.body).isOneShot())
        val text = request.text()
        for (excluded in listOf("ORGANIZER", "ATTENDEE", "METHOD:", "Private", "BEGIN:VALARM", "ATTACH:", "host@", "guest@"))
            assertFalse(text.contains(excluded))
        assertTrue(text.contains("UID:meeting-0915@example.test"))
        assertTrue(text.contains("DTSTART:20270210T090000Z"))
        assertTrue(text.contains("DTEND:20270210T103000Z"))
        assertTrue(text.contains("SEQUENCE:2"))
        val doc = DavDocument(text, DavKind.Event)
        assertEquals("Weekly planning", doc.field("SUMMARY"))
        assertEquals("https://meet.jit.si/WeeklyPlanning", doc.meetingLinks().single().toString())
        assertEquals(MailChange.Current, book().preview(event(), false) {}.change)
        assertEquals(1, writes.size)
    }

    @Test fun onlyAHigherRevisionMayReplaceTheExactUntouchedCopyAndRemovalRequiresApproval() {
        create()
        val client = book()
        val newer = event { it.replace("SEQUENCE:2", "SEQUENCE:3").replace("Weekly planning", "New title") }
        val replace = client.preview(newer, false) {}
        assertEquals(MailChange.Update, replace.change)
        assertEquals("Weekly planning", replace.before?.field("SUMMARY"))
        client.commit(replace, now) {}
        assertEquals("\"v1\"", writes[1].header("If-Match"))
        assertEquals(writes[0].url, writes[1].url)
        assertTrue(writes[1].text().contains("SUMMARY:New title"))
        assertEquals(MailChange.Protected, client.preview(event(), true) {}.change)
        val cancel = event("CANCEL") { it.replace("SEQUENCE:2", "SEQUENCE:4") }
        val drop = client.preview(cancel, true) {}
        assertEquals(MailChange.Remove, drop.change)
        assertEquals(2, writes.size)
        client.commit(drop, now) {}
        val last = writes.last()
        assertEquals("DELETE", last.method)
        assertEquals("\"v1\"", last.header("If-Match"))
        assertTrue(requireNotNull(last.body).isOneShot())
        assertEquals(MailChange.Absent, client.preview(cancel, true) {}.change)
        assertTrue(entries.isEmpty())
        assertThrows(IllegalArgumentException::class.java) { client.preview(cancel, false) {} }
    }

    @Test fun editedOrForeignEntriesAndUnrelatedOrganizersAreNeverReplacedOrRemoved() {
        create()
        val old = writes.single()
        val path = old.url.encodedPath
        val later = event { it.replace("SEQUENCE:2", "SEQUENCE:4") }
        val other = event(from = "other@example.test")
        assertEquals(MailChange.Protected, book().preview(other, true) {}.change)
        val alternatives = listOf(resource(old.text().replace("Room 4", "Private note"), path),
            resource(old.text().replace("END:VEVENT", "X-EXAMPLE:value\r\nEND:VEVENT"), path),
            resource(old.text().replace("BEGIN:VEVENT", "X-EXAMPLE:value\r\nBEGIN:VEVENT"), path),
            resource(old.text(), path, "W/\"weak\""), resource(old.text(), "/default/ordinary.ics"),
            resource(old.text(), path, ""), resource(old.text().replace("END:VEVENT", "BEGIN:VALARM\r\nACTION:DISPLAY\r\nEND:VALARM\r\nEND:VEVENT"), path))
        for (row in alternatives) {
            entries = listOf(row)
            val client = book()
            for (remove in listOf(true, false)) {
                val plan = client.preview(later, remove) {}
                assertEquals(MailChange.Protected, plan.change)
                assertThrows(IllegalStateException::class.java) { client.commit(plan, now) {} }
            }
        }
        assertEquals(1, writes.size)
    }

    @Test fun stalePreviewRevokedGrantLostReceiptAndDuplicateUidAreFailClosed() {
        val client = book(true)
        val create = client.preview(event(), false) {}
        assertThrows(IOException::class.java) { client.commit(create, now) {} }
        assertThrows(IllegalStateException::class.java) { client.commit(create, now) {} }
        assertEquals(MailChange.Current, client.preview(event(), false) {}.change)
        val decline = client.preview(event(), true) {}
        val original = entries.single()
        entries = listOf(resource(original.document.raw, original.href, "\"changed\""))
        assertThrows(DavConflict::class.java) { client.commit(decline, now) {} }
        val revoked = client.preview(event(), true) {}
        val previous = reads
        assertThrows(CancellationException::class.java) {
            client.commit(revoked, now) { if (reads > previous) throw CancellationException() }
        }
        entries = entries + resource(original.document.raw, "/default/second.ics")
        assertEquals(MailChange.Protected, client.preview(event(), true) {}.change)
        assertEquals(1, writes.size)
    }

    @Test fun bookingIsCreateOnlyAndNoAddressOrMailBodyGoesIntoTheCalendar() {
        val example = mailCalendarContract().getJSONArray("examples").getJSONObject(2)
        val appointment = MailAppointments.extract(example.getString("subject"), example.getString("text"),
            example.getString("html"), now.toEpochMilli(), example.getString("id"), false).single()
        val item = MailEvent.of(appointment, "guest@example.test")
        create(item)
        val text = writes.single().text()
        assertTrue(text.contains("UID:" + appointment.uid))
        assertTrue(text.contains("SUMMARY:Table at Oak Room"))
        assertTrue(text.contains("DTSTART:20270305T180000Z"))
        assertTrue(text.contains("DTEND:20270305T193000Z"))
        assertFalse(text.contains("guest@") || text.contains("booked") || text.contains("schema.org"))
        assertEquals(MailChange.Current, book().preview(item, false) {}.change)
        assertThrows(IllegalArgumentException::class.java) { book().preview(item, true) {} }
        val existing = entries.single()
        entries = listOf(resource(existing.document.raw.replace("Oak", "Elm"), "/default/elsewhere.ics"))
        assertEquals(MailChange.Protected, book().preview(item, false) {}.change)
        assertEquals(1, writes.size)
    }
}
