package org.schwier.leoposta

import java.io.ByteArrayInputStream
import java.io.IOException
import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class OfflineDavEnvelopeTest {
    private val maximum = OfflineDavCodec.LIMIT + 28

    @Test fun oversizedCopiesAreIdentifiedThroughEveryByteWithBoundedReadsAndCancellation() {
        val content = ByteArray(maximum + 1)
        var calls = 0
        fun issue(): OfflineDavDamage {
            val stream = object : ByteArrayInputStream(content) {
                override fun read(dst: ByteArray, offset: Int, length: Int): Int {
                    check(length <= 65536)
                    calls++
                    return super.read(dst, offset, length)
                }
            }
            return assertThrows(OfflineDavDamage::class.java) {
                OfflineDavStore.readEnvelope(stream, content.size.toLong()) {}
            }
        }
        val first = issue()
        assertTrue(calls > 1)
        assertTrue(first.sameFile(issue()))
        content[content.lastIndex] = 1
        assertFalse(first.sameFile(issue()))
        val stream = content.inputStream()
        var checks = 0
        assertThrows(CancellationException::class.java) {
            OfflineDavStore.readEnvelope(stream, content.size.toLong()) {
                if (++checks > 1) throw CancellationException()
            }
        }
        assertTrue(stream.available() > 0)
    }

    @Test fun theLimitIncludesTheIvAndTagButTheDeclaredLengthMustMatchTheFile() {
        val full = ByteArray(maximum) { it.toByte() }
        assertArrayEquals(full, OfflineDavStore.readEnvelope(full.inputStream(), maximum.toLong()) {})
        for (size in listOf(-1L, 3L, 5L, Long.MAX_VALUE)) {
            assertThrows(IOException::class.java) {
                OfflineDavStore.readEnvelope(ByteArray(4).inputStream(), size) {}
            }
        }
    }

    @Test fun aCopyStaysBoundToTheSameUserAndCollectionAndUnverifiedPasswordsAreRefused() {
        val original = DavLogin("https://dav.example.test/books/a/", "owner", "old")
        OfflineDavStore.checkBinding(original, original, false)
        val renewed = original.copy(password = "new")
        OfflineDavStore.checkBinding(original, renewed, true)
        assertThrows(IllegalStateException::class.java) { OfflineDavStore.checkBinding(original, renewed, false) }
        for (target in listOf(original.copy(user = "different"), original.copy(url = original.url + "elsewhere/"))) {
            assertThrows(IllegalStateException::class.java) { OfflineDavStore.checkBinding(original, target, true) }
        }
    }
}
