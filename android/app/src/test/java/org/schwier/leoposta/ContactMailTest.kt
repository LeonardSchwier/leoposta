package org.schwier.leoposta

import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class ContactMailTest {
    private val inbox = ContactFolder("INBOX", false)
    private val archive = ContactFolder("Archive", false)
    private val all = ContactFolder("All", true)
    private fun letter(uid: Long, id: String = "") = Letter(uid, "Sender", "Subject", uid, false, false, messageId = id)

    @Test fun resultMayOpenFromFoldersOrReaderButNeverInterruptsOtherWork() {
        val a = Account("a@example.test", "fixture", "localhost", "localhost")
        val b = a.copy(email = "b@example.test")
        val allowed = setOf(Page.Folders, Page.Inbox, Page.Reader)
        for (page in Page.entries) {
            assertEquals(page in allowed, canOpenContactMail(page, a, a, false))
            assertFalse(canOpenContactMail(page, a, b, false))
            assertFalse(canOpenContactMail(page, a, null, false))
            assertFalse(canOpenContactMail(page, a, a, true))
        }
    }

    @Test fun uniqueValidAddresses() {
        val emails = (1..12).map { "a$it@example.test" }
        val fields = listOf("invalid", "A1@example.test", "a1@example.test") + emails
        val doc = DavDocument("BEGIN:VCARD\r\nVERSION:3.0\r\n" +
            fields.joinToString("") { "EMAIL:$it\r\n" } + "END:VCARD\r\n", DavKind.Contact)
        assertTrue(contactAddresses(doc) == listOf("A1@example.test") + emails.drop(1).take(9))
    }

    @Test fun exactMailbox() {
        val wanted = setOf("A@example.test")
        assertTrue(exactContact(wanted, listOf("other@example.test", "a@example.TEST")))
        assertFalse(exactContact(wanted, listOf("aa@example.test", "a@example.test.invalid")))
    }

    @Test fun folderRules() {
        fun folder(leaf: String, tag: String = "") = selectContactFolder("Root/$leaf", leaf, listOf(tag), true)
        assertNull(selectContactFolder("Missing", "Missing", emptyList(), false))
        for (tag in listOf("\\noSelect", "\\NONEXISTENT", "\\Trash", "\\Junk")) assertNull(folder("Other", tag))
        for (leaf in listOf("JUNK", "Spam", "Trash", "Papierkorb", "Junk Mail", "Deleted Items")) assertNull(folder(leaf))
        for (tag in listOf("\\ALL", "\\Important", "\\Flagged")) assertTrue(folder("Other", tag)?.virtual == true)
        for (leaf in listOf("All Mail", "Flagged", "Important", "Alle Nachrichten")) assertTrue(folder(leaf)?.virtual == true)
        for (leaf in listOf("Spam research", "Junkyard", "All projects", "Trash archive")) {
            assertEquals(ContactFolder("Root/$leaf", false), folder(leaf))
        }
    }

    @Test fun virtualCopiesOnly() {
        val order = mutableListOf<ContactFolder>()
        val result = collectContactMail(listOf(all, inbox, archive), {}) { folder, emit ->
            order.add(folder)
            emit(letter(1, "same"))
            if (folder.virtual) {
                emit(letter(2, "extra"))
                emit(letter(3, "extra"))
                emit(letter(4))
                emit(letter(5))
            }
        }
        assertEquals(listOf(inbox, archive, all), order)
        assertEquals(5, result.total)
        assertEquals(listOf("All", "All", "All", "Archive", "INBOX"), result.hits.map { it.folder })
    }

    @Test fun newestAcrossFolders() {
        val result = collectContactMail(listOf(all, inbox, archive), {}) { folder, emit ->
            for (uid in 1L..150L) emit(letter(uid, if (folder.virtual) "id1" else "id$uid"))
        }
        assertEquals(300, result.total)
        assertEquals((150L downTo 101L).flatMap { listOf(it, it) }, result.hits.map { it.letter.uid })
    }

    @Test fun candidateLimitDiscardsOnlyTheIncompleteFolderAtFiftyThousandAndOne() {
        val result = collectContactMail(listOf(inbox, archive), {}) { folder, emit ->
            val count = if (folder == inbox) 50_001 else 50_000
            scanContactRanges(count, {}, { first, last ->
                assertTrue(last - first in 0..499)
                (first..last).toList()
            }) { values ->
                assertTrue(values.size in 1..100)
                values.forEach { emit(letter(it.toLong())) }
            }
        }
        assertEquals(50_000, result.total)
        assertEquals(listOf("INBOX"), result.failed)
        assertEquals((50_000L downTo 49_901L).toList(), result.hits.map { it.letter.uid })
        assertTrue(result.hits.all { it.folder == "Archive" })
    }

    @Test fun sparseMatchesVisitTheOldestPartialBlockAndAllowCancellation() {
        val found = mutableListOf<Int>()
        scanContactRanges(60_001, {}, { first, last ->
            listOf(1, 60_001).filter { it in first..last }
        }) { found.addAll(it) }
        assertEquals(listOf(60_001, 1), found)
        var batches = 0
        assertThrows(CancellationException::class.java) {
            scanContactRanges(700, { if (batches == 1) throw CancellationException() },
                { first, last -> (first..last).toList() }) { batches++ }
        }
        assertEquals(1, batches)
    }

    @Test fun physicalFoldersStillCountWhenVirtualDeduplicationCannotStayBounded() {
        val result = collectContactMail(listOf(all, inbox, archive), {}) { folder, emit ->
            if (folder.virtual) fail("Virtual copies cannot be identified completely")
            for (uid in 1L..25_001L) emit(letter(uid, folder.name + uid))
        }
        assertEquals(50_002, result.total)
        assertEquals(100, result.hits.size)
        assertEquals(listOf("All"), result.failed)
    }

    @Test fun oneVeryLargeMessageIdCannotExhaustTheComparisonBudget() {
        val huge = "x".repeat(8193)
        val found = collectContactMail(listOf(inbox, archive, all), {}) { folder, emit ->
            if (folder.virtual) fail("A virtual search would have an incomplete seen set")
            emit(letter(1, if (folder == inbox) huge else "normal"))
        }
        assertEquals(2, found.total)
        assertEquals(listOf("All"), found.failed)
        val retried = collectContactMail(listOf(inbox, all), {}) { folder, emit ->
            if (!folder.virtual) {
                emit(letter(1, huge))
                error("incomplete")
            }
            emit(letter(2, "other"))
        }
        assertEquals(1, retried.total)
        assertEquals(listOf("INBOX"), retried.failed)
    }

    @Test fun loadedEnvelopeBatchesReleaseTheirHeadersOnSuccessFailureAndCancellation() {
        val session = javax.mail.Session.getInstance(java.util.Properties())
        class Tracked : com.sun.mail.imap.IMAPMessage(session) {
            var cleared = 0
            override fun invalidateHeaders() { cleared++ }
        }
        val batch = List(100) { Tracked() }
        consumeContactBatch(batch) { check(it.size == 100) }
        assertTrue(batch.all { it.cleared == 1 })
        assertThrows(IllegalStateException::class.java) {
            consumeContactBatch(batch) { error("failed") }
        }
        assertTrue(batch.all { it.cleared == 2 })
        assertThrows(CancellationException::class.java) {
            consumeContactBatch(batch) { throw CancellationException() }
        }
        assertTrue(batch.all { it.cleared == 3 })
    }

    @Test fun incompleteFolderRollsBack() {
        val result = collectContactMail(listOf(inbox, all), {}) { folder, emit ->
            emit(letter(1, "private"))
            if (!folder.virtual) error("private")
        }
        assertEquals(listOf("INBOX"), result.failed)
        assertEquals(1, result.total)
        assertEquals("All", result.hits.single().folder)
        for (value in listOf(inbox, result, result.hits.single())) {
            assertFalse(value.toString().contains(Regex("private|All|INBOX|Subject")))
        }
    }

    @Test fun cancelSearch() {
        assertThrows(CancellationException::class.java) {
            collectContactMail(listOf(inbox), {}) { _, _ -> throw CancellationException() }
        }
        var checks = 0
        assertThrows(CancellationException::class.java) {
            collectContactMail(listOf(inbox), { if (++checks == 2) throw CancellationException() }) { _, emit ->
                emit(letter(1))
                fail()
            }
        }
    }
}
