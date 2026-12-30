package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class ReaderParityTest {
    @Test fun resultFromAnotherFolderRequestsItsNormalListOnceForThisAccount() {
        val preview = RelatedPreview()
        assertFalse(preview.take(1, "INBOX"))
        preview.set(1, "Archive")
        assertTrue(preview.take(1, "Archive"))
        assertFalse(preview.take(1, "Archive"))
        preview.set(1, "Archive")
        assertFalse(preview.take(2, "Archive"))
        assertFalse(preview.take(1, "Archive"))
        preview.set(2, "Archive")
        assertFalse(preview.take(2, "INBOX"))
        assertFalse(preview.take(2, "Archive"))
        preview.set(3, "Archive")
        preview.clear()
        assertFalse(preview.take(3, "Archive"))
    }

    @Test fun threadUsesExactIdsAndKeepsCurrentWhenLimited() {
        val parent = Letter(2, "parent", "same", 1, true, false, messageId = "<id@example.test>")
        val orphan = parent.copy(uid = 4, messageId = "<id@example.test.more.test>")
        val reply = parent.copy(uid = 3, messageId = "<reply@example.test>", references = parent.messageId)
        val rows = listOf(ReaderItem("INBOX", parent), ReaderItem("INBOX", orphan),
            ReaderItem("Sent", reply), ReaderItem("Archive", reply.copy(uid = 9)))
        val result = readerConversation(rows.first(), rows)
        assertEquals(listOf(2L, 3L), result.map { it.letter.uid })
        assertEquals("Sent", result.last().folder)
        val many = (10L..70L).map { ReaderItem("Sent", reply.copy(uid = it, messageId = "<$it@example.test>", date = it)) }
        val bounded = readerConversation(rows.first(), many)
        assertEquals(30, bounded.size)
        assertTrue(rows.first() in bounded)
    }

    @Test fun noThreadBySubjectAndNoServerQueryForUnsafeTokens() {
        assertTrue(readerIds("<x@example.test>\r\nOther: text").isEmpty())
        assertTrue(readerIds("<x\"><@example.test>").isEmpty())
        val row = ReaderItem("INBOX", Letter(2, "a", "Re: test", 2, true, false))
        assertEquals(listOf(row), readerConversation(row, listOf(row.copy(folder = "Sent"))))
    }

    @Test fun plainUrlsUseSamePolicyAndDoNotIncludePunctuation() {
        val runs = readerContent("", "Siehe https://news.example.test/a?b=1. Danach http://other.example.test/").runs
        assertEquals("https://news.example.test/a?b=1", runs.mapNotNull { it.link }.single().url)
        assertEquals("Siehe https://news.example.test/a?b=1. Danach http://other.example.test/", runs.joinToString("") { it.text })
        assertNull(readerLink("https://example.test/a%0d%0aBcc"))
        assertNull(readerLink("https://example.test/#\u202e"))
        assertNull(readerLink("https://localhost.local/"))
    }

    @Test fun previewsRequireKnownContentAndBoundDimensions() {
        assertEquals(ReaderFormat.Pdf, readerFormat("%PDF-1.6".toByteArray()))
        assertEquals(ReaderFormat.Image, readerFormat(byteArrayOf(-1, -40, -1, 0)))
        assertNull(readerFormat("<html>look.jpg</html>".toByteArray()))
        assertEquals(4, readerSample(4000, 3000))
        assertNull(readerSample(Int.MAX_VALUE, Int.MAX_VALUE))
        assertNull(readerSample(0, 10))
    }

    @Test fun showsOnlyLocalCidBindingsAndReceivedTrace() {
        val refs = readerInline("""<img src="cid:test"><img src="cid:test"><img src="https://remote.test/pixel">""",
            mapOf("test" to 0, "pixel" to 1))
        assertEquals(listOf(0), refs)
        val hops = readerRoute("Received: from a.test\r\n by b.test; Tue\r\nReceived: from earlier.test by a.test\r\n\r\nbody")
        assertEquals(listOf("from earlier.test by a.test", "from a.test by b.test; Tue"), hops)
    }
}
