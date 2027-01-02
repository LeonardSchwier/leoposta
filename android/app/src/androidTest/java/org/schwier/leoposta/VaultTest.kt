package org.schwier.leoposta

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test

class VaultTest {
    @Test fun encryptedRoundTripAndRemoval() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val fixture = Account("test@example.test", "fictional-only", "imap.example.test", "smtp.example.test")
        assertTrue(Vault.accounts(ctx).isEmpty())
        try {
            Vault.replace(ctx, listOf(fixture))
            assertEquals(listOf(fixture), Vault.accounts(ctx))
            val base = ctx.noBackupFilesDir.resolve("accounts")
            assertFalse(base.readText().contains(fixture.password))
            val original = base.readBytes()
            val backup = base.resolveSibling(base.name + ".bak")
            check(!backup.exists() && base.renameTo(backup))
            assertThrows(java.io.IOException::class.java) { Vault.checkStatus(ctx, fixture) }
            assertFalse(base.exists())
            assertArrayEquals(original, backup.readBytes())
            assertEquals(listOf(fixture), Vault.accounts(ctx))
            assertArrayEquals(original, base.readBytes())
            assertFalse(backup.exists())
        } finally {
            Vault.replace(ctx, emptyList())
        }
        assertTrue(Vault.accounts(ctx).isEmpty())
    }

    @Test fun nativeGenerationChange() {
        assertEquals(-1L, Cursor.advance(3, 5, 4, 9))
        assertEquals(9L, Cursor.advance(3, 5, 5, 9))
    }
}
