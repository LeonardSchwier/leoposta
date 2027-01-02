package org.schwier.leoposta

import java.nio.ByteBuffer
import java.util.UUID
import org.junit.Assert.*
import org.junit.Test

class OfflineDavCodecTest {
    private val url = "https://dav.example.test/u/address/"
    private val book = OfflineDavBook(url, DavKind.Contact)
    private val codec = OfflineDavCodec(book)
    private val path = url + "erika.vcf"

    private fun card(title: String = "Erika", etag: String = "\"one\"", location: String = path) =
        DavResource(location, etag, DavDocument(
            "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:item\r\nFN:$title\r\nNOTE:First\r\nEND:VCARD\r\n", DavKind.Contact))

    private fun original() = book.refresh(null, listOf(card()), 42L)

    private fun edited() = book.edit(original(), path, "Öffnungszeiten 🌍", "")

    private fun rejected(block: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java, block)
    }

    @Test fun allDocumentKindsKeepTheirOriginalPropertiesAndLocalChanges() {
        for (kind in DavKind.entries) {
            val current = OfflineDavBook(url, kind)
            val writer = OfflineDavCodec(current)
            val row = DavResource(url + "item", "\"v1\"", DavDocument(newDav(kind, when (kind) {
                DavKind.Contact -> mapOf("FN" to "Muster")
                DavKind.Task -> mapOf("SUMMARY" to "Garden")
                DavKind.Event -> mapOf("SUMMARY" to "Standup", "DTSTART" to "2027-02-02")
            }), kind))
            val initial = current.refresh(null, listOf(row), 1042L)
            val local = current.edit(initial, row.href, "Öffnungszeiten 🌍", "First\nSecond")
            val result = writer.decode(writer.encode(local))
            assertEquals(local.revision, result.revision)
            assertEquals(1042L, result.refreshedAt)
            assertEquals(row.document.raw, result.resources.single().document.raw)
            assertEquals(row.href, result.resources.single().href)
            assertEquals(row.etag, result.resources.single().etag)
            assertEquals(local.changes.single().uid, result.changes.single().uid)
            assertEquals(mapOf(current.titleKey to "Öffnungszeiten 🌍", current.notesKey to "First\nSecond"),
                current.fields(result.changes.single()))
            for (record in listOf(result, result.changes.single())) {
                assertFalse(record.toString().contains("Öffnungszeiten"))
                assertFalse(record.toString().contains(row.href))
            }
        }
    }

    @Test fun absentAndExplicitlyClearedValuesSurviveWithTheirTransferState() {
        val cleared = book.edit(original(), path, "Erika", "")
        for (copy in listOf(cleared, book.verifying(cleared, path), book.refresh(cleared, emptyList(), 87))) {
            val result = codec.decode(codec.encode(copy))
            val change = result.changes.single()
            assertEquals(copy.changes.single().mark, change.mark)
            assertEquals("Erika", change.baseTitle)
            assertEquals("First", change.baseNotes)
            assertEquals(path, change.path)
            assertEquals("\"one\"", change.etag)
            assertNull(change.title)
            assertEquals("", change.notes)
            assertEquals(copy.resources.size, result.resources.size)
        }
    }

    @Test fun anEmptyOrNonAsciiEntityTagKeepsOtherRecordsEditable() {
        for (tag in listOf("\"\"", "W/\"\"", "\"café\"", "W/\"aé\"")) {
            val readOnly = card("Example", tag, url + "visitor.vcf")
            val visitor = DavResource(readOnly.href, tag, DavDocument(
                readOnly.document.raw.replace("UID:item", "UID:other"), DavKind.Contact))
            val current = book.refresh(null, listOf(card(), visitor), 8)
            val snapshot = codec.decode(codec.encode(current))
            assertEquals(2, snapshot.resources.size)
            assertEquals(tag, snapshot.resources[1].etag)
            assertTrue(book.canEdit(snapshot, path))
            assertFalse(book.canEdit(snapshot, visitor.href))
            rejected { book.edit(snapshot, visitor.href, "New", "") }
        }
    }

    @Test fun longReadOnlyDocumentsAreNotTruncatedToTheModifiedUtfLimit() {
        val text = "A".repeat(68_000)
        val large = card().document.raw.replace("END:VCARD", "X-KEEP:$text\r\nEND:VCARD")
        val item = DavResource(path, "", DavDocument(large, DavKind.Contact))
        val copy = codec.decode(codec.encode(book.refresh(null, listOf(item), 5)))
        assertFalse(book.canEdit(copy, path))
        assertEquals(large, copy.resources.single().document.raw)
    }

    @Test fun refusesWrongLocationAndTypeOrMalformedRecordBeforeReplacingTheCopy() {
        val local = edited()
        val data = codec.encode(local)
        rejected { OfflineDavCodec(OfflineDavBook(url + "other/", DavKind.Contact)).decode(data) }
        rejected { OfflineDavCodec(OfflineDavBook(url, DavKind.Task)).decode(data) }
        rejected { codec.encode(OfflineDavCopy(local.revision, 0, local.resources, local.changes)) }
        rejected { codec.encode(OfflineDavCopy(UUID(0, 0), 42, local.resources, local.changes)) }
        rejected { codec.encode(OfflineDavCopy(local.revision, 42, local.resources + local.resources, emptyList())) }
        rejected { codec.encode(OfflineDavCopy(local.revision, 42, local.resources, local.changes + local.changes)) }
        rejected { codec.encode(OfflineDavCopy(local.revision, 42, emptyList(), local.changes)) }
    }

    @Test fun rejectsUnknownFormatTruncationTrailingDataAndInvalidCountsOrUtf8() {
        val data = codec.encode(edited())
        for (index in listOf(0, 1, 17, 26, 30, data.size / 2, data.lastIndex)) {
            rejected { codec.decode(data.copyOf(index)) }
        }
        rejected { codec.decode(data + byteArrayOf(0)) }
        rejected { codec.decode(data.clone().apply { this[0] = 127 }) }
        for (size in listOf(-1, 5001, Int.MAX_VALUE)) {
            rejected { codec.decode(data.clone().apply { ByteBuffer.wrap(this).putInt(26, size) }) }
        }
        for (size in listOf(-1, Int.MAX_VALUE, data.size)) {
            rejected { codec.decode(data.clone().apply { ByteBuffer.wrap(this).putInt(30, size) }) }
        }
        rejected { codec.decode(data.clone().apply { this[34] = 0xff.toByte() }) }
        rejected { codec.decode(data.clone().apply { this[lastIndex] = 127 }) }
        rejected { codec.decode(ByteArray(8 * 1024 * 1024 + 1)) }
    }
}
