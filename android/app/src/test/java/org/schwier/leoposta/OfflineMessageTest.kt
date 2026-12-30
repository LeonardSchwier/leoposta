package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test
import java.io.File

class OfflineMessageTest {
    @Test fun liveWindowReplacesDeletedRowsAndKeepsOnlyOlderRowsOfSameGeneration() {
        fun row(uid: Long, generation: Long = 1) =
            Letter(Mail.identity(generation, uid), "", "", 0, false, false)
        val old = listOf(row(4), row(3), row(2), row(1))
        val current = listOf(row(5), row(3))
        assertEquals(current + listOf(row(2), row(1)), refreshSnapshot(old, current, 2))
        assertEquals(current, refreshSnapshot(old, current, 3))
        assertEquals(emptyList<Letter>(), refreshSnapshot(old, emptyList(), 2))
        val reset = listOf(row(5, 2))
        assertEquals(reset, refreshSnapshot(old, reset, 1))
    }

    @Test fun encryptedCachePayloadIncludesBodyHeadersAndAttachments() {
        val raw = "From: Sender <s@example.test>\r\nSubject: Example\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<b>Hi</b>"
        val mail = Mail.parse(raw.byteInputStream())
        assertEquals("Hi", mail.text)
        assertEquals("<b>Hi</b>", mail.html)
        assertTrue(mail.headers.contains("Subject: Example"))
        assertFalse(mail.headers.contains("<b>"))
        assertEquals("s@example.test", mail.from)

        val source = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { it.resolve("android/app/src/androidTest/assets/offline-mail.eml") }
            .first { it.isFile }.readText().replace("\r\n", "\n").replace("\n", "\r\n")
        val mixed = Mail.parse(source.byteInputStream())
        assertEquals("Text from the saved copy.", mixed.text.trim())
        assertTrue(mixed.headers.contains("X-Fixture: header only"))
        assertFalse(mixed.headers.contains(mixed.text.trim()))
        assertEquals("offline.bin", mixed.files.single().name)
        assertArrayEquals(byteArrayOf(0, 1, 2, -1, -128), mixed.files.single().bytes)
    }
}
