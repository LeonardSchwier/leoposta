package org.schwier.leoposta

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test

class SnoozeStateTest {
    @Test fun encryptedStatePreservesSignedPackedIdentitiesAndAccountSeparation() {
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        val a = Account("snooze@example.invalid", "fixture", "imap.example.invalid", "smtp.example.invalid")
        val b = a.copy(email = "other@example.invalid")
        val record = SnoozeRecord("fixture", "<private@test>", "Confidential", 99,
            Mail.identity(0xffffffffL, 123), moving = true)
        check(Vault.accounts(c).isEmpty())
        try {
            Vault.replace(c, listOf(a, b))
            SnoozeBook(c, a).save(listOf(record))
            assertEquals(listOf(record), SnoozeBook(c, a).read())
            assertTrue(SnoozeBook(c, b).read().isEmpty())
            assertFalse(SnoozeBook(c, a).file.baseFile.readBytes().decodeToString().contains("Confidential"))
            Snooze.remove(c, a)
            assertTrue(SnoozeBook(c, a).read().isEmpty())
        } finally {
            Snooze.remove(c, a)
            Snooze.remove(c, b)
            Vault.replace(c, emptyList())
        }
    }
}
