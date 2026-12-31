package org.schwier.leoposta

import java.time.LocalDate

internal class MailCopyCandidate(val letter: Letter, val size: Int)
internal class MailCopyProgress(val name: String, val scanned: Int, val total: Int, val listed: Int, val available: Int, val bytes: Long)

internal interface MailCopySource {
    val validity: Long
    val count: Int
    fun verify()
    fun batch(first: Int, last: Int, since: LocalDate?): List<MailCopyCandidate>
    fun read(uid: Long): ByteArray
}

internal interface MailCopySink {
    fun body(folder: String, uid: Long, data: ByteArray): Long
    fun rows(folder: String, data: ByteArray): Long
}

internal class MailCopyTransfer(
    private val sink: MailCopySink,
    private val checkpoint: suspend () -> Unit,
    private val progress: (MailCopyProgress) -> Unit
) {
    suspend fun copy(name: String, since: LocalDate?, source: MailCopySource): MailCopyFolder {
        checkpoint()
        val count = source.count
        val validity = source.validity
        check(count >= 0 && validity in 1..0xffffffffL)
        val total = minOf(count, 5000)
        val rows = mutableListOf<MailCopyRow>()
        var available = 0
        var bytes = 0L
        var previous = 0x100000000L
        var scanned = 0
        var estimated = 8L
        fun verify() {
            source.verify()
            check(source.validity == validity)
        }
        fun report() = progress(MailCopyProgress(name, scanned, total, rows.size, available, bytes))
        verify()
        report()
        while (scanned < total) {
            checkpoint()
            verify()
            val last = count - scanned
            val length = minOf(100, total - scanned)
            val hits = source.batch(last - length + 1, last, since)
            verify()
            check(hits.size <= length && (since != null || hits.size == length))
            for (hit in hits) {
                val letter = hit.letter
                val size = hit.size
                val id = Mail.checkedUid(validity, letter.uid)
                check(id < previous && size >= 0)
                previous = id
                estimated += descriptorSize(letter)
                check(estimated <= MailCopyCodec.ROWS_LIMIT)
                checkpoint()
                verify()
                val saved = if (size > 2097152) null else {
                    val body = source.read(letter.uid)
                    check(body.size == size)
                    checkpoint()
                    verify()
                    val stored = sink.body(name, letter.uid, body)
                    check(stored in size.toLong()..size + 4096L)
                    bytes += stored
                    available++
                    size
                }
                rows.add(MailCopyRow(letter, saved))
                report()
            }
            scanned += length
            report()
        }
        checkpoint()
        verify()
        val encoded = MailCopyCodec.encodeRows(rows)
        checkpoint()
        verify()
        val stored = sink.rows(name, encoded)
        check(stored in encoded.size.toLong()..encoded.size + 4096L)
        checkpoint()
        verify()
        return MailCopyFolder(name, validity, rows.size, available, bytes + stored, count > total)
    }

    private fun descriptorSize(item: Letter): Long {
        val fields = listOf(item.from, item.subject, item.replyTo, item.to, item.cc, item.messageId, item.references)
        return 22L + fields.sumOf { it.toByteArray().size + 4L }
    }
}
