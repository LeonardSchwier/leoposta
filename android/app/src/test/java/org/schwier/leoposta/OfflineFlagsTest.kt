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

    @Test fun anAcknowledgedReadAndStarRemainVisibleInTheDownloadedWindow() {
        val state = FlagState("aa".repeat(16))
        val remote = row.copy(read = true, starred = true)
        state.add("INBOX", listOf(id), InboxChange.Read)
        state.add("INBOX", listOf(id), InboxChange.Star)
        assertEquals(setOf(id), state.replay("INBOX", 7) { _, _ -> }.confirmed)
        assertTrue(state.pending.isEmpty())
        repeat(2) { state.fetched("INBOX", listOf(remote), listOf(row)) }
        assertEquals(remote, state.project("INBOX", listOf(row)).single())
    }

    @Test fun liveValuesChangeIndependentlyAndOnlyForMatchingCopiedMessages() {
        val state = FlagState("aa".repeat(16))
        val next = row.copy(uid = id + 1)
        val missing = row.copy(uid = id + 2)
        val saved = listOf(row, next)
        val first = listOf(row.copy(read = true), next.copy(starred = true), missing.copy(read = true))
        state.fetched("INBOX", first, saved)
        assertEquals(first.take(2), state.project("INBOX", saved))
        assertEquals(2, state.applied.size)
        assertTrue(state.pending.isEmpty())
        state.fetched("INBOX", listOf(row.copy(starred = true)), saved)
        assertEquals(listOf(row.copy(starred = true), first[1]), state.project("INBOX", saved))
        assertEquals(saved, state.project("Archive", saved))
        state.add("INBOX", listOf(id), InboxChange.Unstar)
        state.fetched("INBOX", listOf(row.copy(starred = true, read = true)), saved)
        assertEquals(row.copy(read = true), state.project("INBOX", saved).first())
        assertEquals(InboxChange.Unstar, state.pending.single().change)
        assertEquals(first[1], state.project("INBOX", saved).last())
        state.fetched("INBOX", listOf(row.copy(uid = Mail.identity(23, 42))), saved)
        assertTrue(state.applied.isEmpty())
        assertTrue(state.pending.isEmpty())
    }

    @Test fun restoredConfirmationsBelongToOneCopyButUnsentChangesSurviveReplacement() {
        val one = "ab".repeat(16)
        val two = "cd".repeat(16)
        for (generation in listOf(one, two, null)) {
            val state = FlagState(generation)
            state.restore(FlagEdit("INBOX", id, InboxChange.Read), true, one)
            state.restore(FlagEdit("INBOX", id, InboxChange.Star), false, one)
            state.restore(FlagEdit("Archive", id, InboxChange.Star), true, null)
            assertEquals(row.copy(read = generation == one, starred = true), state.project("INBOX", listOf(row)).single())
            assertEquals(generation == null, state.project("Archive", listOf(row)).single().starred)
            assertEquals(InboxChange.Star, state.pending.single().change)
        }
    }

    @Test fun anOrdinaryOnlineRefreshStillRetiresConfirmedCacheFlags() {
        val state = FlagState()
        state.add("INBOX", listOf(id), InboxChange.Star, acknowledged = true)
        state.fetched("INBOX", listOf(row))
        assertTrue(state.applied.isEmpty())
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
