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

    @Test fun managedSelectionKeepsMailAndAttachmentsButRetiresTheOldCache() {
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val fixture = Account("offline@example.test", "fictional-only", "imap.example.test", "smtp.example.test")
        val uid = Mail.identity(11, 42)
        val older = Mail.identity(11, 41)
        val raw = instrumentation.context.assets.open("offline-mail.eml").bufferedReader().use { it.readText() }
            .replace("\r\n", "\n").replace("\n", "\r\n").toByteArray()
        val cache = Offline(context)
        fun saved(folder: String, id: Long) =
            Offline(context).message(fixture, folder, id) { throw UnknownHostException() }
        assertTrue(Vault.accounts(context).isEmpty())
        try {
            Vault.replace(context, listOf(fixture))
            cache.message(fixture, "Archive", uid) { raw }
            assertTrue(saved("Archive", uid).cached)
            val index = kotlinx.coroutines.runBlocking {
                cache.copies(fixture).replace(null, MailCopyScope(3, emptyList()), 1L) { sink ->
                    val rows = listOf(
                        MailCopyRow(Letter(uid, "Person", "Stored", 10, false, false), raw.size),
                        MailCopyRow(Letter(older, "Person", "Too large", 9, false, false), null)
                    )
                    val size = sink.body("INBOX", uid, raw) + sink.rows("INBOX", MailCopyCodec.encodeRows(rows))
                    listOf(MailCopyFolder("INBOX", 11, 2, 1, size, false))
                }
            }
            assertEquals(index.generation, Offline(context).copies(fixture).index()!!.generation)
            assertThrows(BodyUnavailable::class.java) { saved("Archive", uid) }
            assertThrows(BodyUnavailable::class.java) { saved("INBOX", older) }
            assertThrows(BodyUnavailable::class.java) { saved("INBOX", Mail.identity(12, 42)) }
            val restored = saved("INBOX", uid)
            assertTrue(restored.cached)
            assertEquals("Text from the saved copy.", restored.value.text.trim())
            assertTrue(restored.value.headers.contains("X-Fixture: header only"))
            assertArrayEquals(byteArrayOf(0, 1, 2, -1, -128), restored.value.files.single().bytes)
            assertThrows(javax.net.ssl.SSLException::class.java) {
                cache.message(fixture, "INBOX", uid) { throw javax.net.ssl.SSLException(UnknownHostException()) }
            }
            assertThrows(javax.mail.AuthenticationFailedException::class.java) {
                cache.message(fixture, "INBOX", uid) {
                    throw javax.mail.AuthenticationFailedException().apply { setNextException(UnknownHostException()) }
                }
            }
            assertThrows(javax.mail.MessageRemovedException::class.java) {
                cache.message(fixture, "INBOX", uid) {
                    throw javax.mail.MessageRemovedException().apply { setNextException(UnknownHostException()) }
                }
            }
            cache.message(fixture, "Archive", uid) { raw }
            assertThrows(BodyUnavailable::class.java) { saved("Archive", uid) }
            val flags = OfflineFlags(context)
            val savedList = checkNotNull(cache.copies(fixture).listing("INBOX"))
            val snapshot = Snapshot(savedList.letters, true, savedList.generation)
            val original = savedList.letters.first()
            fun observe(row: Letter) {
                val live = Snapshot(listOf(row), false, savedList.generation)
                repeat(2) {
                    assertEquals(row, OfflineFlags(context).sync(fixture, "INBOX", live).value.single())
                }
                assertEquals(row, OfflineFlags(context).sync(fixture, "INBOX", snapshot).value.first())
            }
            observe(original.copy(read = true))
            observe(original.copy(starred = true))
            flags.opened(fixture, "INBOX", uid, true)
            assertTrue(cache.copies(fixture).remove(index.generation))
            assertTrue(flags.status(fixture, "INBOX").isNotEmpty())
            assertThrows(UnknownHostException::class.java) { saved("Archive", uid) }
            assertThrows(UnknownHostException::class.java) { saved("INBOX", uid) }
        } finally {
            if (Vault.accounts(context) == listOf(fixture)) {
                OfflineFlags(context).remove(fixture)
                Vault.replace(context, emptyList())
                cache.removeAccount(fixture)
            }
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
