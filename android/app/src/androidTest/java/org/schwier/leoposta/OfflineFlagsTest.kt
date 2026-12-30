package org.schwier.leoposta

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test

class OfflineFlagsPersistenceTest {
    @Test fun encryptedQueueSurvivesRestartAndIsAccountScoped() {
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        val a = Account("queue@example.invalid", "fixture", "imap.example.invalid", "smtp.example.invalid")
        val b = a.copy(email = "other@example.invalid")
        val row = Letter(Mail.identity(11, 42), "from", "body", 0, false, false)
        val source = "Confidential Mailbox"
        val snapshot = Snapshot(listOf(row), true)
        check(Vault.accounts(c).isEmpty())
        try {
            Vault.replace(c, listOf(a, b))
            OfflineFlags(c).opened(a, source, row.uid, true)
            val flags = OfflineFlags(c)
            assertFalse(flags.file(a).baseFile.readBytes().decodeToString().contains(source))
            assertTrue(flags.sync(a, source, snapshot).value.single().read)
            assertFalse(flags.sync(b, source, snapshot).value.single().read)
            assertFalse(flags.sync(a, "INBOX", snapshot).value.single().read)
            flags.remove(a)
            assertFalse(flags.file(a).baseFile.exists())
            assertFalse(flags.sync(a, source, snapshot).value.single().read)
        } finally {
            OfflineFlags(c).remove(a)
            OfflineFlags(c).remove(b)
            Vault.replace(c, emptyList())
        }
    }
}
