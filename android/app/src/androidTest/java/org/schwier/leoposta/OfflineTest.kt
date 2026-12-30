package org.schwier.leoposta

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import java.net.UnknownHostException

class OfflineTest {
    @Test fun cachedMailIsBoundToCurrentAccountGeneration() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val fixture = Account("test@example.test", "fictional-only", "imap.example.test", "smtp.example.test")
        assertTrue(Vault.accounts(ctx).isEmpty())
        val cache = Offline(ctx)
        try {
            Vault.replace(ctx, listOf(fixture))
            val saved = cache.read(fixture, "INBOX", 42) { "private fixture" }
            assertFalse(saved.cached)
            val offline = cache.read(fixture, "INBOX", 42) { throw UnknownHostException() }
            assertTrue(offline.cached)
            assertEquals(saved.value, offline.value)
            assertThrows(UnknownHostException::class.java) {
                cache.read(fixture, "Other", 42) { throw UnknownHostException() }
            }
            Vault.replace(ctx, emptyList())
            assertThrows(UnknownHostException::class.java) {
                cache.read(fixture, "INBOX", 42) { throw UnknownHostException() }
            }
        } finally {
            Vault.replace(ctx, emptyList())
        }
    }
}
