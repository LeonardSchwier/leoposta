package org.schwier.leoposta

import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MailCopyIndexTest {
    private val generation = "abcd".repeat(8)
    private val folder = MailCopyFolder("INBOX", 4294967295L, 2, 1, 3000000L, true)
    private fun row(uid: Long, bytes: Int?) = MailCopyRow(
        Letter(uid, "Sender", "Subject 📨", -1, true, false, "Reply", "To", "Cc", "<id>", "<parent>"), bytes
    )
    private val rows = listOf(row(Mail.identity(folder.validity, 4294967295L), 2097152), row(Mail.identity(folder.validity, 1), null))

    @Test fun contractWindowsIncludeBoundaryDaysAndClampMonthEnds() {
        val contract = generateSequence(File(".").absoluteFile) { it.parentFile }
            .map { it.resolve("docs/contracts/mail-copy.json") }.first { it.isFile }.readText().let(::JSONObject)
        val dates = contract.getJSONArray("cutoffs")
        for (i in 0 until dates.length()) {
            val sample = dates.getJSONObject(i)
            val scope = MailCopyScope(sample.getInt("months"), emptyList())
            assertEquals(LocalDate.parse(sample.getString("first")), scope.since(LocalDate.parse(sample.getString("today"))))
        }
        val today = Instant.parse(contract.getString("asOf")).atZone(ZoneOffset.UTC).toLocalDate()
        val windows = contract.getJSONArray("windows")
        val samples = contract.getJSONArray("samples")
        for (i in 0 until windows.length()) {
            val window = windows.getJSONObject(i)
            val paths = if (window.getBoolean("archive")) listOf("Archive") else emptyList()
            val scope = MailCopyScope(window.getInt("months"), paths)
            val first = scope.since(today)
            val total = (0 until samples.length()).count {
                val item = samples.getJSONObject(it)
                item.getString("folder") in scope.folders && (first == null || LocalDate.parse(item.getString("internal")) >= first)
            }
            assertEquals(window.getInt("total"), total)
        }
    }

    @Test fun onlyInboxIgnoresCaseAndInvalidSelectionsFail() {
        val scope = MailCopyScope(0, listOf("B", "inbox", "b", "B", " B "))
        assertEquals(listOf("INBOX", "B", "b", " B "), scope.folders)
        assertNull(scope.since(LocalDate.now()))
        for (paths in listOf(listOf(""), listOf("x\u0085"), listOf("x".repeat(501)), List(100) { it.toString() })) {
            assertThrows(IllegalArgumentException::class.java) { MailCopyScope(3, paths) }
        }
        assertThrows(IllegalArgumentException::class.java) { MailCopyScope(6, emptyList()) }
    }

    @Test fun indexPreservesCountersAndRejectsBadIdentities() {
        val index = MailCopyIndex(generation, 12, 123L, listOf(folder))
        val encoded = MailCopyCodec.encode(index)
        val restored = MailCopyCodec.decode(encoded)
        assertEquals(generation, restored.generation)
        assertEquals(123L, restored.created)
        assertEquals(12, restored.scope.months)
        assertEquals(listOf("INBOX"), restored.scope.folders)
        val item = restored.folders.single()
        assertEquals(4294967295L, item.validity)
        assertEquals(3000000L, item.bytes)
        assertTrue(item.truncated)
        for (bad in listOf(generation.uppercase(), generation.drop(1), "g".repeat(32))) {
            assertThrows(IllegalArgumentException::class.java) { MailCopyIndex(bad, 3, 1L, listOf(folder)) }
        }
        assertThrows(IllegalArgumentException::class.java) { MailCopyIndex(generation, 3, 1, listOf(folder, folder)) }
        for (uid in listOf(0L, 4294967296L)) {
            assertThrows(IllegalArgumentException::class.java) { MailCopyFolder("INBOX", uid, 0, 0, 1, false) }
        }
        assertThrows(IllegalArgumentException::class.java) { MailCopyFolder("INBOX", 1, 1, 2, 1, false) }
        assertThrows(IllegalArgumentException::class.java) { MailCopyFolder("INBOX", 1, 5001, 0, 1, false) }
        for (bad in listOf(encoded.dropLast(1).toByteArray(), encoded + 0, ByteArray(MailCopyCodec.INDEX_LIMIT + 1))) {
            assertThrows(IllegalArgumentException::class.java) { MailCopyCodec.decode(bad) }
        }
    }

    @Test fun rowsPreserveMetadataAndRejectOrderSizeCountAndMalformedRecords() {
        val encoded = MailCopyCodec.encodeRows(rows)
        val restored = MailCopyCodec.decodeRows(encoded, folder)
        assertEquals(rows.map { it.letter }, restored.map { it.letter })
        assertEquals(listOf(2097152, null), restored.map { it.bytes })
        for (bad in listOf(rows.reversed(), rows + rows.last(), List(5001) { rows.last() })) {
            assertThrows(IllegalArgumentException::class.java) { MailCopyCodec.encodeRows(bad) }
        }
        assertThrows(IllegalArgumentException::class.java) { row(0, 0) }
        assertThrows(IllegalArgumentException::class.java) { row(Mail.identity(1, 1), 2097153) }
        for (bad in listOf(encoded + 0, encoded.copyOf(8), ByteArray(MailCopyCodec.ROWS_LIMIT + 1))) {
            assertThrows(IllegalArgumentException::class.java) { MailCopyCodec.decodeRows(bad, folder) }
        }
        for (wrong in listOf(MailCopyFolder("INBOX", folder.validity, 2, 2, 3000000, false), MailCopyFolder("INBOX", folder.validity, 1, 1, 3000000, false))) {
            assertThrows(IllegalArgumentException::class.java) { MailCopyCodec.decodeRows(encoded, wrong) }
        }
    }
    @Test fun hostileLengthsFlagsIdentifiersAndUtf8AreRejectedBeforeUse() {
        val encoded = MailCopyCodec.encodeRows(rows)
        val invalid = listOf(
            encoded.clone().apply { java.nio.ByteBuffer.wrap(this).putLong(8, 0) },
            encoded.clone().apply { java.nio.ByteBuffer.wrap(this).putInt(30, Int.MAX_VALUE) },
            encoded.clone().apply { this[28] = 2 },
            encoded.clone().apply { this[34] = -1 }
        )
        for (data in invalid) {
            assertThrows(IllegalArgumentException::class.java) { MailCopyCodec.decodeRows(data, folder) }
        }
        val index = MailCopyCodec.encode(MailCopyIndex(generation, 3, 1, listOf(folder)))
        index[8] = 'G'.code.toByte()
        assertThrows(IllegalArgumentException::class.java) { MailCopyCodec.decode(index) }
        assertThrows(IllegalArgumentException::class.java) {
            MailCopyCodec.encodeRows(listOf(MailCopyRow(rows.first().letter.copy(subject = "\uD800"), 0)))
        }
    }
    @Test fun packedIdentitiesPreserveUnsignedUidOrderAndRequireMatchingValidity() {
        val max = 4294967295L
        for (validity in listOf(1L, 2147483647L, 2147483648L, max)) {
            val expected = listOf(max, 2147483648L, 1L).map { row(Mail.identity(validity, it), null) }
            val folder = MailCopyFolder("INBOX", validity, 3, 0, 1000, false)
            val data = MailCopyCodec.encodeRows(expected)
            assertEquals(expected.map { it.letter.uid }, MailCopyCodec.decodeRows(data, folder).map { it.letter.uid })
            val wrong = MailCopyFolder("INBOX", if (validity == 1L) 2L else 1L, 3, 0, 1000, false)
            assertThrows(IllegalArgumentException::class.java) { MailCopyCodec.decodeRows(data, wrong) }
            assertThrows(IllegalArgumentException::class.java) { MailCopyCodec.encodeRows(expected.reversed()) }
        }
        assertThrows(IllegalArgumentException::class.java) {
            MailCopyCodec.encodeRows(listOf(row(Mail.identity(2, 20), null), row(Mail.identity(1, 10), null)))
        }
        assertThrows(IllegalArgumentException::class.java) { row(1L shl 32, null) }
        assertThrows(IllegalArgumentException::class.java) { row(1L, 0) }
    }
}
