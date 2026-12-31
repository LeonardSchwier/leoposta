package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class OfflineFlagsTest {
    private val id = Mail.identity(7, 42)
    private val row = Letter(id, "a", "sample", 1, false, false)

    @Test fun searchingFreshResultsNeverDiscardsOrReplaysQueuedFlags() {
        val state = FlagState()
        val stale = Mail.identity(6, 42)
        state.add("INBOX", listOf(id), InboxChange.Read, acknowledged = true)
        state.add("INBOX", listOf(stale, id), InboxChange.Star)
        state.add("Archive", listOf(id), InboxChange.Read)
        val pending = state.pending
        val applied = state.applied
        assertEquals(row.copy(starred = true), state.searchResults("INBOX", listOf(row)).single())
        assertEquals(row.copy(read = true, starred = true), state.project("INBOX", listOf(row)).single())
        assertEquals(pending, state.pending)
        assertEquals(applied, state.applied)
    }

    @Test fun coalescePerFolderAndFlagOnly() {
        val state = FlagState()
        state.add("INBOX", listOf(id), InboxChange.Read)
        state.add("INBOX", listOf(id), InboxChange.Star)
        state.add("INBOX", listOf(id, id), InboxChange.Unread)
        state.add("Archive", listOf(id), InboxChange.Read)
        assertEquals(3, state.pending.size)
        assertEquals(row.copy(starred = true), state.project("INBOX", listOf(row)).single())
        assertEquals(row.copy(read = true), state.project("Archive", listOf(row)).single())
        assertThrows(IllegalArgumentException::class.java) { state.add("INBOX", listOf(id), InboxChange.Move) }
    }

    @Test fun staleUidAndMissingMessageNeverReachStore() {
        val state = FlagState()
        state.add("INBOX", listOf(id, Mail.identity(8, 42)), InboxChange.Star)
        val attempted = mutableListOf<Long>()
        val report = state.replay("INBOX", 8) { uid, _ ->
            attempted.add(uid)
            throw javax.mail.MessageRemovedException()
        }
        assertEquals(listOf(Mail.identity(8, 42)), attempted)
        assertEquals(2, report.stale)
        assertTrue(state.pending.isEmpty())
        assertEquals(listOf(row), state.project("INBOX", listOf(row)))
    }

    @Test fun freshGenerationRetiresOldIntentsWithoutWritableConnection() {
        val state = FlagState()
        state.add("INBOX", listOf(id), InboxChange.Read)
        state.add("Archive", listOf(id), InboxChange.Unread)
        assertEquals(1, state.fetched("INBOX", listOf(row.copy(uid = Mail.identity(14, 42)))))
        assertEquals("Archive", state.pending.single().folder)
        assertFalse(state.project("INBOX", listOf(row)).single().read)
    }

    @Test fun interruptionKeepsOnlyUnconfirmedAndReplayUsesDesiredValue() {
        val state = FlagState()
        state.add("INBOX", listOf(id, id + 1, id + 2), InboxChange.Read)
        val result = state.replay("INBOX", 7) { uid, _ ->
            if (uid == id + 1) throw java.io.IOException()
        }
        assertEquals(setOf(id), result.confirmed)
        assertEquals(listOf(id + 1, id + 2), state.pending.map { it.uid })
        assertTrue(state.project("INBOX", listOf(row)).single().read)
        state.add("INBOX", listOf(id + 1), InboxChange.Unread)
        val applied = mutableMapOf<Long, InboxChange>()
        state.replay("INBOX", 7) { uid, change -> applied[uid] = change }
        assertEquals(mapOf(id + 1 to InboxChange.Unread, id + 2 to InboxChange.Read), applied)
        assertTrue(state.pending.isEmpty())
    }
}
