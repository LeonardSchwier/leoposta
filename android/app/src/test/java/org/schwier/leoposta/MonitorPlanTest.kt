package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class MonitorPlanTest {
    @Test fun distinctAccountAndFolderScopes() {
        val account = Account("a@example.invalid", "test", "imap.example.invalid", "smtp.example.invalid")
        val key = monitorKey(account, "INBOX")
        assertNotEquals(key, monitorKey(account.copy(email = "b@example.invalid"), "INBOX"))
        assertNotEquals(key, monitorKey(account, "Archive"))
        assertEquals(key, monitorKey(account.copy(password = "changed"), "INBOX"))
    }

    @Test fun invalidCheckpointOutsideImapRange() {
        assertNull(checkpoint("4294967296:1"))
        assertNull(checkpoint("1:4294967296"))
    }

    @Test fun earlierUnreadSurvivesReadTailAndUidGaps() {
        assertTrue(unreadSince(12, 1040) { 14L in it })
        assertFalse(unreadSince(1040, 1040) { error("duplicate") })
    }

    @Test fun boundedScanIncludesTail() {
        val scanned = mutableListOf<LongRange>()
        assertFalse(unreadSince(0, 513) {
            scanned.add(it)
            false
        })
        assertEquals(listOf(1L..256L, 257L..512L, 513L..513L), scanned)
    }
}
