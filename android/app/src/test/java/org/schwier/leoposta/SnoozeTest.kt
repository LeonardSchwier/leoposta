package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class SnoozeTest {
    private val first = SnoozeRecord("a", "<same@test>", "Projects", 50)
    private val second = first.copy(id = "b", until = 100)

    @Test fun exactGenerationAndUidBeatEarlierUnboundRecords() {
        val key = Mail.identity(23, 9)
        val bound = second.copy(key = key)
        assertEquals(mapOf(key to bound), snoozeCopies(listOf(first, bound), listOf(key), 23))
    }

    @Test fun lostMoveReplyDoesNotStealAnotherRecordsCopy() {
        val missing = first.copy(key = Mail.identity(3, 5), moving = true)
        val uid = Mail.identity(3, 8)
        assertEquals(second, snoozeCopies(listOf(missing, second), listOf(uid), 3)[uid])
        val refused = first.copy(refusals = 5)
        assertEquals(second, snoozeCopies(listOf(refused, second), listOf(uid), 3)[uid])
    }

    @Test fun resetGenerationBindsOldestToLowestOnce() {
        val low = Mail.identity(9, 3)
        val high = Mail.identity(9, 20)
        val former = first.copy(key = Mail.identity(7, 20))
        val bound = snoozeCopies(listOf(second, former), listOf(high, low, high), 9)
        assertEquals(former, bound[low])
        assertEquals(second, bound[high])
        assertEquals(2, bound.size)
    }

    @Test fun retryAndRetentionAreBounded() {
        assertFalse(first.due(49))
        assertTrue(first.due(50))
        assertFalse(first.copy(refusals = 5).due(100))
        assertFalse(first.copy(woken = 60).due(100))
        assertTrue(first.copy(woken = 60).suppresses("<same@test>", 80))
        assertFalse(first.copy(woken = 60).suppresses("<different@test>", 80))
        assertFalse(first.copy(woken = 60).suppresses("<same@test>", 60 + 31L * 86400000))
    }
}
