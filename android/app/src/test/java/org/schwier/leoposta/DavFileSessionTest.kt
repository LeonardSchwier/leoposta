package org.schwier.leoposta

import java.io.ByteArrayInputStream
import java.io.InputStream
import org.junit.Assert.*
import org.junit.Test

class DavFileSessionTest {
    private val account = Account("reader@example.test", "fixture", "imap.example.test", "smtp.example.test")
    private val book = DavLogin("https://dav.example.test/books/a/", "reader", "fixture")
    private val contact = DavKind.Contact
    private val uri = "content://picker.example.test/file/1"

    @Test fun changingAccountServiceOrCollectionInvalidatesTheOperation() {
        val target = DavFileTarget(account, contact, book)
        assertTrue(target.matches(account, book))
        assertFalse(target.matches(account.copy(imapPort = 999), book))
        assertFalse(target.matches(account.copy(email = "test@example.test"), book))
        assertFalse(target.matches(account.copy(imap = "other.example.test"), book))
        assertFalse(target.matches(account, book.copy(url = "https://dav.example.test/books/b/")))
        assertFalse(target.matches(account, book.copy(user = "different")))
        assertThrows(IllegalArgumentException::class.java) { DavFileTarget(account, DavKind.Task, book) }
        assertFalse(target.toString().contains("reader"))
        assertFalse(target.toString().contains("fixture"))
    }

    @Test fun lockedReturnIsHeldForTheSameSelectionAndConsumedOnce() {
        val session = DavFileSession()
        val target = session.open(account, contact, book)
        val ticket = requireNotNull(session.select(target, false))
        assertTrue(session.launch(ticket))
        assertFalse(session.launch(ticket))
        assertNull(session.select(target, true))
        session.interrupt(target)
        assertSame(ticket, session.picker)
        session.complete(ticket, uri)
        assertNull(session.picker)
        assertNull(session.claim(target, account, book, unlocked = false))
        val result = requireNotNull(session.claim(target, account, book, unlocked = true))
        assertFalse(result.writing)
        assertEquals(uri, result.uri)
        assertNull(session.claim(target, account, book, unlocked = true))
        session.complete(ticket, uri)
        assertNull(session.claim(target, account, book, unlocked = true))
    }

    @Test fun oldResultsCancellationAndWrongOwnerCannotTriggerWrites() {
        val session = DavFileSession()
        val first = session.open(account, contact, book)
        val old = requireNotNull(session.select(first, true))
        assertTrue(session.launch(old))
        session.close(first)
        val next = session.open(account, contact, book)
        val cancel = requireNotNull(session.select(next, false))
        assertTrue(session.launch(cancel))
        session.complete(old, uri)
        session.close(first)
        assertSame(next, session.target)
        assertSame(cancel, session.picker)
        session.complete(cancel, null)
        assertNull(session.selection)
        val active = requireNotNull(session.select(next, true))
        assertTrue(session.launch(active))
        session.complete(active, uri)
        assertNull(session.claim(next, account.copy(email = "other@example.test"), book, true))
        assertNull(session.claim(next, account, book, true))
        assertNull(session.selection)
    }

    @Test fun badDocumentLocationsAndStaleCallbacksAreDiscarded() {
        val session = DavFileSession()
        val target = session.open(account, DavKind.Event, book)
        for (invalid in listOf("https://files.example.test/a", "file:///a", "content:/a", "content://a@b/item", "")) {
            val selection = requireNotNull(session.select(target, true))
            assertTrue(session.launch(selection))
            session.complete(selection, invalid)
            assertNull(session.selection)
            assertTrue(session.feedback.isNotBlank())
        }
        session.close(target)
        assertNull(session.select(target, false))
    }

    @Test fun leavingCancelsOnlyTheCurrentOperationAndKeepsPartialWarning() {
        val session = DavFileSession()
        val target = session.open(account, contact, book)
        val first = requireNotNull(session.begin(target, writing = true))
        assertNull(session.begin(target, writing = true))
        assertNull(session.select(target, true))
        session.interrupt(target)
        assertFalse(session.busy)
        assertTrue(session.feedback.contains("bereits"))
        val second = requireNotNull(session.begin(target, writing = false))
        assertFalse(session.finish(first, "Ungültig"))
        assertTrue(session.busy)
        assertTrue(session.finish(second, "Erledigt"))
        assertFalse(session.busy)
        assertEquals("Erledigt", session.feedback)
        session.close(target)
        assertNull(session.target)
    }

    @Test fun inputHasAHardLimitEvenIfTheProviderDoesNotReportItsSize() {
        val data = ByteArray(DavFileCodec.MAX_BYTES) { 42 }
        assertArrayEquals(data, readDavFile(ByteArrayInputStream(data)))
        assertThrows(IllegalArgumentException::class.java) { readDavFile(ByteArrayInputStream(data + 1.toByte())) }
        assertThrows(IllegalArgumentException::class.java) {
            readDavFile(object : InputStream() {
                override fun read(): Int = 0
                override fun read(buffer: ByteArray, off: Int, len: Int): Int = 0
            })
        }
    }

    @Test fun partialResultsKeepConfirmedCountsWhenTheActivityStops() {
        val session = DavFileSession()
        val target = session.open(account, contact, book)
        val progress = DavFileProgress(2, 1)
        requireNotNull(session.begin(target, writing = true, progress = progress))
        progress.imported.incrementAndGet()
        progress.skipped.incrementAndGet()
        session.interrupt(target)
        assertTrue(session.feedback.contains("1 importiert · 3 übersprungen · 1 abgelehnt"))
        assertTrue(session.feedback.contains("bereits"))
        assertFalse(session.busy)
    }
}
