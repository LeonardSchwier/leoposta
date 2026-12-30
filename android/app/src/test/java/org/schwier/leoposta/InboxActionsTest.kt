package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test
import java.io.IOException
import java.util.concurrent.CancellationException

class InboxActionsTest {
    @Test fun recordsOnlyConfirmedChangesAndStopsOnLostConnection() {
        val touched = mutableListOf<Long>()
        val batch = inboxBatch(listOf(1L, 2L, 3L, 4L)) {
            touched += it
            if (it == 2L) throw IllegalArgumentException("stale")
            if (it == 3L) throw IOException("offline")
            it + 12
        }
        assertEquals(listOf(1L, 2L, 3L), touched)
        assertEquals(mapOf(1L to 13L), batch.confirmed)
        assertEquals(2, batch.failed)
        assertEquals(1, batch.skipped)
        assertTrue(batch.description().contains("2"))
        assertTrue(batch.description().contains("1"))
        assertFalse(batch.description().contains("offline"))
    }

    @Test fun unknownDestinationUidIsMovedButCannotBeUndone() {
        val batch = inboxBatch(listOf(8L, 9L)) { if (it == 8L) -10L else null }
        assertEquals(2, batch.confirmed.size)
        assertEquals(listOf(-10L), batch.undoKeys())
        assertEquals(1, batch.withoutUndo)
    }

    @Test fun updatesOnlySelectedRowsAndPreservesConcurrentChanges() {
        val first = Letter(1, "one", "", 0, false, false)
        val second = first.copy(uid = 2L, starred = true)
        val result = applyInboxChanges(listOf(first, second), setOf(2L), InboxChange.Read)
        assertEquals(listOf(first, second.copy(read = true)), result)
        assertEquals(listOf(first), applyInboxChanges(result, setOf(2L), InboxChange.Move))
    }

    @Test fun cancelledBulkWorkNeverRestarts() {
        assertThrows(CancellationException::class.java) {
            inboxBatch(listOf(4L)) { throw CancellationException() }
        }
    }

    @Test fun rebindingMoveToAnotherFolderOrAccountClearsThePreviousNoticeAndUndo() {
        val account = Account("a@example.invalid", "test", "imap.example.invalid", "smtp.example.invalid")
        val work = InboxWork()
        val moved = inboxBatch(listOf(8L), "Archive") { 9L }
        work.bind(account, "INBOX")
        work.notice = "Archiv"
        work.rememberMove(moved)
        work.bind(account, "INBOX")
        assertTrue(work.canUndo())
        assertEquals("Archiv", work.notice)
        work.bind(account, "Projects")
        assertEquals("", work.notice)
        assertFalse(work.canUndo())
        work.notice = "Archiv"
        work.rememberMove(moved)
        assertTrue(work.canUndo())
        work.bind(account.copy(email = "b@example.invalid"), "Projects")
        assertEquals("", work.notice)
        assertFalse(work.canUndo())
    }
}
