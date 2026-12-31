package org.schwier.leoposta

import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class CombinedMailTest {
    private val packed = Long.MIN_VALUE + 7
    private fun letter(uid: Long, date: Long = 1) = Letter(uid, "", "", date, false, false)

    @Test fun inboxOpenRequiresTheSameAccountFolderAndMailboxGeneration() {
        val owner = Account("one@example.test", "", "imap.example.test", "smtp.example.test")
        val wanted = InboxOpen(owner, packed)
        val fresh = letter(packed).copy(subject = "Updated")
        val rows = listOf(letter(7), fresh)
        assertSame(fresh, wanted.resolve(owner, "INBOX", rows))
        assertNull(wanted.resolve(null, "INBOX", rows))
        assertNull(wanted.resolve(owner.copy(email = "two@example.test"), "INBOX", rows))
        assertNull(wanted.resolve(owner.copy(imap = "other.example.test"), "INBOX", rows))
        assertNull(wanted.resolve(owner, "Archive", rows))
        assertNull(wanted.resolve(owner, "INBOX", listOf(letter(7))))
        assertNull(wanted.resolve(owner, "INBOX", emptyList()))
        assertNull(wanted.resolve(owner, "INBOX", rows + fresh))
    }

    @Test fun rowsKeepFullIdentityAndBreakTiesByOwnerThenDescendingUid() {
        val first = letter(packed)
        val rows = inboxRows(listOf(
            listOf(first, letter(7), first.copy(date = 0)),
            emptyList(),
            listOf(letter(packed), letter(1, Long.MAX_VALUE), letter(2, Long.MIN_VALUE))
        ))
        assertEquals(listOf(
            InboxId(2, 1), InboxId(0, 7), InboxId(0, packed), InboxId(2, packed), InboxId(2, 2)
        ), rows.map { it.id })
        assertSame(first, rows[2].letter)
        assertTrue(inboxRows(emptyList()).isEmpty())
    }

    @Test fun partialResultsStayWithTheirOwnerAndIgnoreUnexpectedKeys() {
        val rows = inboxRows(listOf(listOf(letter(packed), letter(8), letter(9)), listOf(letter(packed))))
        val calls = mutableMapOf<Int, List<Long>>()
        val report = applyInboxFlags(rows.map { it.id }.toSet(), InboxChange.Read) { owner, ids, action ->
            assertEquals(InboxChange.Read, action)
            assertNull(calls.put(owner, ids))
            if (owner == 1) error("Unavailable")
            InboxBatch(mapOf(8L to null, 99L to null), 1, 0, null, setOf(9L, 88L))
        }
        assertEquals(mapOf(0 to listOf(9L, 8L, packed), 1 to listOf(packed)), calls)
        assertEquals(setOf(InboxId(0, 8)), report.confirmed)
        assertEquals(setOf(InboxId(0, 9)), report.queued)
        assertEquals(setOf(InboxId(0, packed), InboxId(1, packed)), report.failed)
        assertEquals(report.confirmed + report.queued, report.applied)
        assertEquals("1 bestätigt · 1 lokal gespeichert, Abgleich ausstehend · 2 fehlgeschlagen oder unklar", report.description())
        val changed = updateInboxRows(rows, report, InboxChange.Read)
        assertEquals(report.applied, changed.filter { it.letter.read }.map { it.id }.toSet())
        assertEquals(rows, updateInboxRows(changed, report, InboxChange.Unread))
    }

    @Test fun queuedStarOnlyChangesSelectedOwner() {
        val rows = inboxRows(listOf(listOf(letter(packed)), listOf(letter(packed))))
        val selected = setOf(rows.last().id)
        val report = applyInboxFlags(selected, InboxChange.Star) { _, ids, _ ->
            InboxBatch(emptyMap(), 0, 0, null, ids.toSet())
        }
        assertEquals(selected, report.queued)
        assertTrue(report.failed.isEmpty())
        val changed = updateInboxRows(rows, report, InboxChange.Star)
        assertEquals(listOf(false, true), changed.map { it.letter.starred })
        assertEquals(rows, updateInboxRows(changed, report, InboxChange.Unstar))
    }

    @Test fun cancellationStopsFurtherOwners() {
        var calls = 0
        assertThrows(CancellationException::class.java) {
            applyInboxFlags(setOf(InboxId(0, 1), InboxId(1, 1)), InboxChange.Unread) { _, _, _ ->
                calls++
                throw CancellationException()
            }
        }
        assertEquals(1, calls)
    }

    @Test fun filingIsRejectedBeforeWriting() {
        for (action in listOf(InboxChange.Move, InboxChange.Archive)) {
            assertThrows(IllegalArgumentException::class.java) {
                applyInboxFlags(setOf(InboxId(0, 1)), action) { _, _, _ ->
                    throw AssertionError("Unexpected write")
                }
            }
        }
    }
}
