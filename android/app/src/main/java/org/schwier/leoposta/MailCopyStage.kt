package org.schwier.leoposta

import java.nio.ByteBuffer
import java.security.MessageDigest

internal class MailCopyStage(
    private val files: MailCopyRecords.Generation,
    private val selection: MailCopyScope
) : MailCopySink {
    private class Summary(val bytes: Long, val bodies: ByteArray)

    private val completed = mutableListOf<Summary>()
    private val bodies = MessageDigest.getInstance("SHA-256")
    private var bytes = 0L
    private var count = 0
    private var closed = false

    private fun identity(id: Long, length: Int): ByteArray =
        ByteBuffer.allocate(12).putLong(id).putInt(length).array()

    private fun expect(name: String) {
        check(!closed && name == selection.folders.getOrNull(completed.size))
    }

    @Synchronized override fun body(folder: String, uid: Long, data: ByteArray): Long {
        expect(folder)
        check(count < 5000 && uid ushr 32 != 0L && (uid and 0xffffffffL) != 0L)
        val written = files.put(folder, uid, data)
        bodies.update(identity(uid, data.size))
        bytes += written
        count++
        return written
    }

    @Synchronized override fun rows(folder: String, data: ByteArray): Long {
        expect(folder)
        val written = files.put(folder, null, data)
        completed.add(Summary(bytes + written, bodies.digest()))
        bytes = 0
        count = 0
        return written
    }

    @Synchronized fun finish(folders: List<MailCopyFolder>) {
        check(!closed && count == 0 && completed.size == selection.folders.size)
        closed = true
        check(folders.map { it.name } == selection.folders)
        for ((i, folder) in folders.withIndex()) {
            val actual = completed[i]
            check(folder.bytes == actual.bytes)
            val rows = files.get(folder.name, null)
            try {
                for (entry in MailCopyCodec.decodeRows(rows, folder)) {
                    entry.bytes?.let { bodies.update(identity(entry.letter.uid, it)) }
                }
                check(MessageDigest.isEqual(actual.bodies, bodies.digest()))
            } finally {
                rows.fill(0)
            }
        }
    }

    @Synchronized fun close() {
        closed = true
    }
}
