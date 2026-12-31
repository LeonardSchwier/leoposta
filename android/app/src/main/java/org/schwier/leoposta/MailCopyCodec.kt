package org.schwier.leoposta

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException

internal object MailCopyCodec {
    const val INDEX_LIMIT = 262144
    const val ROWS_LIMIT = 8388608
    private const val indexTag = 0x4d434901
    private const val rowsTag = 0x4d435201

    private fun ByteBuffer.text(value: String) {
        require(value.length <= remaining() - 4)
        val raw = value.toByteArray(Charsets.UTF_8)
        require(raw.size <= remaining() - 4 && raw.toString(Charsets.UTF_8) == value)
        putInt(raw.size)
        put(raw)
    }

    private fun ByteBuffer.text(max: Int): String {
        val size = int
        require(size in 0..minOf(max, remaining()))
        val slice = slice()
        slice.limit(size)
        position(position() + size)
        return Charsets.UTF_8.newDecoder().decode(slice).toString()
    }

    private fun ByteBuffer.flag(): Boolean {
        val value = get().toInt()
        require(value in 0..1)
        return value == 1
    }

    private fun ByteBuffer.flag(value: Boolean) {
        put(if (value) 1.toByte() else 0.toByte())
    }

    private fun write(limit: Int, tag: Int, block: ByteBuffer.() -> Unit): ByteArray {
        val buffer = ByteBuffer.allocate(limit)
        buffer.putInt(tag)
        try {
            buffer.block()
        } catch (_: java.nio.BufferOverflowException) {
            throw IllegalArgumentException()
        }
        return buffer.array().copyOf(buffer.position())
    }

    private fun <T> read(data: ByteArray, limit: Int, tag: Int, block: ByteBuffer.() -> T): T {
        require(data.size in 8..limit)
        val buffer = ByteBuffer.wrap(data)
        require(buffer.int == tag)
        try {
            val result = buffer.block()
            require(!buffer.hasRemaining())
            return result
        } catch (_: java.nio.BufferUnderflowException) {
            throw IllegalArgumentException()
        } catch (_: CharacterCodingException) {
            throw IllegalArgumentException()
        }
    }

    fun encode(index: MailCopyIndex): ByteArray = write(INDEX_LIMIT, indexTag) {
        text(index.generation)
        putInt(index.months)
        putLong(index.created)
        putInt(index.folders.size)
        for (folder in index.folders) {
            text(folder.name)
            putLong(folder.validity)
            putInt(folder.listed)
            putInt(folder.available)
            putLong(folder.bytes)
            flag(folder.truncated)
        }
    }

    fun decode(data: ByteArray): MailCopyIndex = read(data, INDEX_LIMIT, indexTag) {
        val generation = text(32)
        val months = int
        val created = long
        val count = int
        require(count in 1..100)
        val folders = List(count) {
            MailCopyFolder(text(2000), long, int, int, long, flag())
        }
        MailCopyIndex(generation, months, created, folders)
    }

    fun encodeRows(rows: List<MailCopyRow>): ByteArray = write(ROWS_LIMIT, rowsTag) {
        require(rows.size <= 5000)
        putInt(rows.size)
        val validity = rows.firstOrNull()?.validity
        var previous = Long.MAX_VALUE
        for (row in rows) {
            val letter = row.letter
            require(row.validity == validity && row.uid < previous)
            previous = row.uid
            putLong(letter.uid)
            putInt(row.bytes ?: -1)
            putLong(letter.date)
            flag(letter.read)
            flag(letter.starred)
            text(letter.from)
            text(letter.subject)
            text(letter.replyTo)
            text(letter.to)
            text(letter.cc)
            text(letter.messageId)
            text(letter.references)
        }
    }

    fun decodeRows(data: ByteArray, folder: MailCopyFolder): List<MailCopyRow> = read(data, ROWS_LIMIT, rowsTag) {
        val count = int
        require(count == folder.listed)
        var previous = Long.MAX_VALUE
        var available = 0
        var total = data.size.toLong()
        val rows = List(count) {
            val identity = long
            val uid = identity and 0xffffffffL
            require((identity ushr 32) == folder.validity && uid in 1L..<previous)
            previous = uid
            val bytes = int.takeUnless { it == -1 }
            if (bytes != null) {
                available++
                total += bytes
            }
            val date = long
            val seen = flag()
            val starred = flag()
            val letter = Letter(identity, text(ROWS_LIMIT), text(ROWS_LIMIT), date, seen, starred,
                text(ROWS_LIMIT), text(ROWS_LIMIT), text(ROWS_LIMIT), text(ROWS_LIMIT), text(ROWS_LIMIT))
            MailCopyRow(letter, bytes)
        }
        require(available == folder.available && total <= folder.bytes)
        rows
    }
}
