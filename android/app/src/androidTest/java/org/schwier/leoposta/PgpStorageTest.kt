package org.schwier.leoposta

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.pgpainless.PGPainless

class PgpStorageTest {
    @Test fun secretIsBoundToOneAccountAndSurvivesReopening() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val a = Account("a@example.test", "fictional", "imap.example.test", "smtp.example.test")
        val b = a.copy(email = "b@example.test")
        assertTrue(Vault.accounts(ctx).isEmpty())
        val keys = PgpKeys(ctx)
        try {
            Vault.replace(ctx, listOf(a, b))
            val key = PGPainless.generateKeyRing().modernKeyRing("Test <a@example.test>", "fixture")
            keys.save(a, key)
            assertFalse(keys.file(a, true).readFully().contentEquals(key.encoded))
            assertNull(keys.secret(b))
            assertEquals(PgpText.fingerprint(key), PgpText.fingerprint(requireNotNull(PgpKeys(ctx).secret(a))))
            keys.delete(a)
            assertNull(keys.secret(a))
        } finally {
            keys.delete(a)
            Vault.replace(ctx, emptyList())
        }
    }
}
