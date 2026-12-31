package org.schwier.leoposta

import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.nio.BufferUnderflowException
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.util.UUID

internal class OfflineDavCodec(private val book: OfflineDavBook) {
    companion object {
        const val LIMIT = 8 * 1024 * 1024
        private const val VERSION = 1
    }

    private fun <T> validated(read: () -> T): T = try {
        read()
    } catch (_: CharacterCodingException) {
        throw IllegalArgumentException()
    } catch (_: BufferUnderflowException) {
        throw IllegalArgumentException()
    }

    fun encode(copy: OfflineDavCopy): ByteArray = validated {
        book.checked(copy)
        val buffer = ByteArrayOutputStream()
        val out = DataOutputStream(buffer)
        fun text(value: String?) {
            if (value == null) {
                out.writeInt(-1)
                return
            }
            require(value.length <= LIMIT - buffer.size() - 4)
            val bytes = value.encodeToByteArray(throwOnInvalidSequence = true)
            require(bytes.size <= LIMIT - buffer.size() - 4)
            out.writeInt(bytes.size)
            out.write(bytes)
        }
        out.writeByte(VERSION)
        out.writeByte(book.kind.ordinal)
        out.writeLong(copy.revision.mostSignificantBits)
        out.writeLong(copy.revision.leastSignificantBits)
        out.writeLong(copy.refreshedAt)
        out.writeInt(copy.resources.size)
        for (row in copy.resources) {
            text(row.href)
            text(row.etag)
            text(row.document.raw)
        }
        out.writeInt(copy.changes.size)
        for (change in copy.changes) {
            text(change.path)
            text(change.uid)
            text(change.etag)
            text(change.baseTitle)
            text(change.baseNotes)
            text(change.title)
            text(change.notes)
            out.writeByte(change.mark.ordinal)
        }
        require(buffer.size() <= LIMIT)
        buffer.toByteArray()
    }

    fun decode(bytes: ByteArray): OfflineDavCopy = validated {
        require(bytes.size <= LIMIT)
        val input = ByteBuffer.wrap(bytes)
        fun text(): String? {
            val length = input.int
            if (length == -1) return null
            require(length in 0..input.remaining())
            val start = input.position()
            input.position(start + length)
            return bytes.decodeToString(start, start + length, throwOnInvalidSequence = true)
        }
        fun string() = requireNotNull(text())
        require(input.get().toInt() == VERSION && input.get().toInt() == book.kind.ordinal)
        val revision = UUID(input.long, input.long)
        val refreshedAt = input.long
        val count = input.int
        require(count in 0..5000)
        val items = List(count) {
            DavResource(string(), string(), DavDocument(string(), book.kind))
        }
        val pending = input.int
        require(pending in 0..100)
        val changes = List(pending) {
            OfflineChange(string(), string(), string(), string(), string(), text(), text(),
                requireNotNull(OfflineMark.entries.getOrNull(input.get().toInt())))
        }
        require(!input.hasRemaining())
        book.checked(OfflineDavCopy(revision, refreshedAt, items, changes))
    }
}
