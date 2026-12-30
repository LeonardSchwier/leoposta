package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class FlagReplayIsolationTest {
    @Test fun unsupportedFlagCannotBlockReadOrStaleRetirement() {
        val state = FlagState()
        val key = Mail.identity(11, 42)
        state.add("INBOX", listOf(key), InboxChange.Star)
        state.add("INBOX", listOf(key), InboxChange.Read)
        state.add("INBOX", listOf(Mail.identity(10, 52)), InboxChange.Star)
        val changed = mutableListOf<InboxChange>()
        val report = state.replay("INBOX", 11, supported = { it == InboxChange.Read }) { _, action -> changed += action }
        assertEquals(listOf(InboxChange.Read), changed)
        assertEquals(1, report.stale)
        assertEquals(1, report.unsupported)
        assertTrue(state.pending.isEmpty())
        assertFalse(report.acknowledges(key, InboxChange.Star))
        assertTrue(report.acknowledges(key, InboxChange.Read))
    }

    @Test fun connectionFailureStillRetiresWrongGenerationsWithoutApplyingThem() {
        val state = FlagState()
        val first = Mail.identity(7, 42)
        state.add("INBOX", listOf(first, Mail.identity(9, 44)), InboxChange.Read)
        state.add("Sent", listOf(Mail.identity(9, 44)), InboxChange.Read)
        val report = state.replay("INBOX", 7) { _, _ -> throw java.io.IOException() }
        assertEquals(1, report.stale)
        assertEquals(listOf(first, Mail.identity(9, 44)), state.pending.map { it.uid })
    }
}
