package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class MailMonitorTest {
    @Test fun missingOrCorruptGenerationStartsFresh() {
        assertNull(checkpoint(null))
        assertNull(checkpoint("broken"))
        assertNull(checkpoint("0:5"))
        assertNull(checkpoint("5:-1"))
    }

    @Test fun preserveEmptyInboxAndUnsignedUidRange() {
        assertEquals(5L to 0L, checkpoint("5:0"))
        assertEquals(6L to 4294967295L, checkpoint("6:4294967295"))
    }

    @Test fun retryDelayGrowsWithJitterAndCaps() {
        assertTrue(retrySeconds(0) in 5L..10L)
        assertTrue(retrySeconds(2) in 20L..40L)
        assertTrue(retrySeconds(100) in 320L..640L)
    }
}
