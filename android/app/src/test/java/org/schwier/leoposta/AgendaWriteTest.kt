package org.schwier.leoposta

import java.io.IOException
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class AgendaWriteTest {
    private val account = Account("reader@example.test", "fixture", "imap.example.test", "smtp.example.test")
    private val login = DavLogin("https://dav.example.test/book/", "fixture", "pass")
    private val date = LocalDate.of(2027, 2, 10)
    private val zone = ZoneId.of("Europe/Berlin")
    private val raw = listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:one", "SUMMARY:Planning",
        "DTSTART:20270210T090000", "DTEND:20270210T103000", "X-EXAMPLE:keep", "END:VEVENT", "END:VCALENDAR").joinToString("\r\n")

    private fun row() = DavResource("/book/one.ics", "\"first\"", DavDocument(raw, DavKind.Event))

    @Test fun previewBelongsToOneSnapshotCollectionAndTimeZone() {
        val original = row()
        val entry = AgendaProjection.build(listOf(original), listOf(date), zone).days.getValue(date).single()
        val change = requireNotNull(AgendaChange.prepare(entry, 0, 30, false, zone))
        assertEquals("2027-02-10 09:30:00", change.fields["DTSTART"])
        assertEquals("2027-02-10 11:00:00", change.fields["DTEND"])
        assertEquals(setOf("DTSTART", "DTEND"), change.fields.keys)
        assertTrue(change.current(login, listOf(original), zone))
        assertFalse(change.current(login, listOf(row()), zone))
        assertFalse(change.current(login, emptyList(), zone))
        assertFalse(change.current(login.copy(url = "https://dav.example.test/other/"), listOf(original), zone))
        assertFalse(change.current(login, listOf(original), ZoneId.of("UTC")))
        assertNull(AgendaChange.prepare(entry, 0, 0, false, zone))
        val updated = DavDocument(original.document.render(change.fields), DavKind.Event)
        assertEquals("keep", updated.field("X-EXAMPLE"))
        assertEquals("one", updated.field("UID"))
    }

    @Test fun cancellationAndLostReceiptCannotReplayTheChange() = runBlocking {
        val session = AgendaWriteSession()
        val grant = DavAccess()
        var attempts = 0
        val error = runCatching {
            session.submit(account, login, grant) {
                assertTrue(session.writing)
                assertFalse(session.submit(account, login, grant) { error("Repeated write") })
                attempts++
                throw IOException()
            }
        }.exceptionOrNull()
        assertTrue(error is IOException)
        assertFalse(session.writing)
        val pending = requireNotNull(session.pending(account, login))
        assertNull(session.pending(account, login.copy(user = "different")))
        assertNull(session.pending(account.copy(imapPort = account.imapPort + 1), login))
        assertSame(pending, session.pending(account, login.copy(password = "new")))
        assertFalse(session.submit(account, login, grant) { attempts++ })
        assertEquals(1, attempts)
        session.confirm(pending)
        assertNull(session.pending(account, login))
        val stopped = runCatching { session.submit(account, login, grant) { grant.revoke().also { attempts++ } } }.exceptionOrNull()
        assertTrue(stopped is CancellationException)
        assertEquals(2, attempts)
        val next = requireNotNull(session.pending(account, login))
        session.confirm(pending)
        assertSame(next, session.pending(account, login))
    }

    @Test fun aRevokedGrantCannotStartAndAConflictDoesNotClaimSuccess() = runBlocking {
        val session = AgendaWriteSession()
        val stopped = DavAccess().also { it.revoke() }
        var attempts = 0
        val denied = runCatching { session.submit(account, login, stopped) { attempts++ } }.exceptionOrNull()
        assertTrue(denied is CancellationException)
        assertEquals(0, attempts)
        assertNull(session.pending(account, login))
        val grant = DavAccess()
        val conflict = runCatching { session.submit(account, login, grant) { throw DavConflict() } }.exceptionOrNull()
        assertTrue(conflict is DavConflict)
        assertNull(session.pending(account, login))
        assertFalse(session.writing)
        assertTrue(session.submit(account, login, grant) { attempts++ })
        assertEquals(1, attempts)
    }
}
