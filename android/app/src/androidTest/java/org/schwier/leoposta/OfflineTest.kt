package org.schwier.leoposta

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import java.net.UnknownHostException

class OfflineTest {
    @Test fun offlineMimeSurvivesReopeningWithinTheCurrentMailbox() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val fixture = Account("offline@example.test", "fictional-only", "imap.example.test", "smtp.example.test")
        val uid = Mail.identity(11, 42)
        val raw = instrumentation.context.assets.open("offline-mail.eml").bufferedReader().use { it.readText() }
            .replace("\r\n", "\n").replace("\n", "\r\n").toByteArray()
        fun reopen(folder: String = "INBOX", message: Long = uid) =
            Offline(context).message(fixture, folder, message) { throw UnknownHostException() }
        assertTrue(Vault.accounts(context).isEmpty())
        try {
            Vault.replace(context, listOf(fixture))
            val saved = Offline(context).message(fixture, "INBOX", uid) { raw }
            assertFalse(saved.cached)
            val restored = reopen()
            assertTrue(restored.cached)
            val mail = restored.value
            assertEquals("Text from the saved copy.", mail.text.trim())
            assertEquals(saved.value.headers, mail.headers)
            assertTrue(mail.headers.contains("X-Fixture: header only"))
            assertFalse(mail.headers.contains(mail.text.trim()))
            assertEquals("offline.bin", mail.files.single().name)
            assertArrayEquals(byteArrayOf(0, 1, 2, -1, -128), mail.files.single().bytes)
            assertThrows(UnknownHostException::class.java) { reopen(folder = "Archive") }
            assertThrows(UnknownHostException::class.java) { reopen(message = Mail.identity(12, 42)) }
            assertThrows(javax.net.ssl.SSLException::class.java) {
                Offline(context).message(fixture, "INBOX", uid) { throw javax.net.ssl.SSLException(UnknownHostException()) }
            }
            assertThrows(javax.mail.AuthenticationFailedException::class.java) {
                Offline(context).message(fixture, "INBOX", uid) {
                    throw javax.mail.AuthenticationFailedException("rejected").apply { setNextException(UnknownHostException()) }
                }
            }
            Vault.replace(context, emptyList())
            Vault.replace(context, listOf(fixture))
            assertThrows(UnknownHostException::class.java) { reopen() }
        } finally {
            Offline(context).remove(fixture)
            Vault.replace(context, emptyList())
        }
    }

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
