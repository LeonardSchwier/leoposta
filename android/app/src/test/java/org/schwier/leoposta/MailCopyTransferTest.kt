package org.schwier.leoposta

import java.io.IOException
import java.time.LocalDate
import java.util.concurrent.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class MailCopyTransferTest {
    private val boundary = LocalDate.of(2026, 9, 30)
    private fun letter(id: Long, validity: Long = 4294967295L) =
        Letter(Mail.identity(validity, id), "Sender", "Subject", 100, false, false)

    private class Sink : MailCopySink {
        val bodies = mutableListOf<Long>()
        var listing: ByteArray? = null
        override fun body(folder: String, uid: Long, data: ByteArray): Long {
            bodies.add(uid)
            return data.size + 28L
        }
        override fun rows(folder: String, data: ByteArray): Long {
            check(listing == null)
            listing = data
            return data.size + 28L
        }
    }

    private inner class Source(override val count: Int) : MailCopySource {
        val ranges = mutableListOf<IntRange>()
        val fetched = mutableListOf<Long>()
        override val validity = 4294967295L
        var valid = true
        var rewrite: ((List<MailCopyCandidate>) -> List<MailCopyCandidate>)? = null
        var bytes = { _: Long -> ByteArray(3) }
        override fun verify() = check(valid)
        override fun read(uid: Long): ByteArray {
            fetched.add(uid)
            return bytes(uid)
        }
        override fun batch(first: Int, last: Int, since: LocalDate?): List<MailCopyCandidate> {
            ranges.add(first..last)
            check(since == boundary || since == null)
            val rows = (last downTo first).filter { since == null || it % 2 == 0 }.map { MailCopyCandidate(letter(it.toLong()), 3) }
            return rewrite?.invoke(rows) ?: rows
        }
    }

    @Test fun anOversizedMessageKeepsItsListEntryAndDoesNotTriggerABodyRead() = runBlocking {
        val source = Source(4)
        source.rewrite = { rows -> listOf(MailCopyCandidate(rows[0].letter, 2097153), rows[1]) }
        val sink = Sink()
        val progress = mutableListOf<MailCopyProgress>()
        val folder = MailCopyTransfer(sink, {}, { progress.add(it) }).copy("INBOX", boundary, source)
        assertEquals(2, folder.listed)
        assertEquals(1, folder.available)
        assertFalse(folder.truncated)
        assertEquals(listOf(letter(2).uid), source.fetched)
        assertEquals(source.fetched, sink.bodies)
        val data = requireNotNull(sink.listing)
        assertEquals(data.size.toLong() + 28 + 3 + 28, folder.bytes)
        val rows = MailCopyCodec.decodeRows(data, folder)
        assertEquals(listOf(4L, 2L), rows.map { it.uid })
        assertNull(rows[0].bytes)
        assertEquals(3, rows[1].bytes)
        assertEquals(2, progress.last().listed)
        assertEquals(1, progress.last().available)
    }

    @Test fun readsAtMostFiveThousandRecentPositionsInSmallBatches() = runBlocking {
        val source = Source(8_000_000)
        source.rewrite = { emptyList() }
        val sink = Sink()
        val folder = MailCopyTransfer(sink, {}, {}).copy("Archive", boundary, source)
        assertTrue(folder.truncated)
        assertEquals(0, folder.listed)
        assertEquals(8_000_000, source.ranges.first().last)
        assertEquals(7_995_001, source.ranges.last().first)
        assertTrue(source.ranges.all { it.count() in 1..500 })
        assertEquals(5000, source.ranges.flatMap { it.toList() }.distinct().size)
        assertTrue(MailCopyCodec.decodeRows(requireNotNull(sink.listing), folder).isEmpty())
    }

    @Test fun aLostGrantOrChangedFolderNeverPublishesTheListing() {
        for (loseGrant in listOf(false, true)) {
            val sink = Sink()
            val source = Source(2)
            var active = true
            source.bytes = {
                if (loseGrant) active = false else source.valid = false
                ByteArray(3)
            }
            assertThrows(IllegalStateException::class.java) {
                runBlocking {
                    MailCopyTransfer(sink, { if (!active) throw CancellationException() }, {}).copy("INBOX", null, source)
                }
            }
            assertNull(sink.listing)
            assertTrue(sink.bodies.isEmpty())
        }
    }

    @Test fun refusingAWindowOrSkippingASelectionStopsTheReplacement() {
        for (mode in 0..5) {
            val source = Source(2)
            val sink = Sink()
            when (mode) {
                0 -> source.rewrite = { it.drop(1) }
                1 -> source.rewrite = { listOf(it.first(), it.first()) }
                2 -> source.rewrite = { it.reversed() }
                3 -> source.rewrite = { listOf(MailCopyCandidate(letter(2, 1), 3), it.last()) }
                4 -> source.bytes = { ByteArray(2) }
                5 -> source.rewrite = { throw IOException() }
            }
            assertThrows(Exception::class.java) {
                runBlocking { MailCopyTransfer(sink, {}, {}).copy("INBOX", null, source) }
            }
            assertNull(sink.listing)
        }
    }

    @Test fun aBodyAtTheLimitIsIncludedAndAServerFailureIsNeverAConfirmedCopy() = runBlocking {
        val source = Source(1)
        val sink = Sink()
        source.rewrite = { listOf(MailCopyCandidate(it.first().letter, 2097152)) }
        source.bytes = { ByteArray(2097152) }
        val first = MailCopyTransfer(sink, {}, {}).copy("INBOX", null, source)
        assertEquals(1, first.available)
        assertEquals(2097152, MailCopyCodec.decodeRows(requireNotNull(sink.listing), first).single().bytes)
        source.bytes = { throw IOException() }
        val replacement = Sink()
        assertThrows(IOException::class.java) {
            runBlocking { MailCopyTransfer(replacement, {}, {}).copy("INBOX", null, source) }
        }
        assertNull(replacement.listing)
    }
}
