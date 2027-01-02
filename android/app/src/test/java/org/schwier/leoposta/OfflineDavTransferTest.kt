package org.schwier.leoposta

import java.io.IOException
import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class OfflineDavTransferTest {
    private val url = "https://dav.example.test/u/address/"
    private val book = OfflineDavBook(url, DavKind.Contact)
    private val path = url + "erika.vcf"

    private fun card(title: String = "Erika", etag: String = "\"one\"", location: String = path) =
        DavResource(location, etag, DavDocument(
            "BEGIN:VCARD\r\nVERSION:3.0\r\nUID:item\r\nFN:$title\r\nNOTE:First\r\nEND:VCARD\r\n", DavKind.Contact))

    private val original = card()
    private val edited = book.edit(book.refresh(null, listOf(original), 42), path, "Sommer", "First")
    private val grant = DavAccess()
    private var current: OfflineDavCopy? = edited
    private var remote = listOf(original)
    private var reads = 0
    private var writes = 0
    private var saves = 0
    private var clock = 420L
    private var beforeRead: () -> Unit = {}
    private var beforeSave: () -> Unit = {}
    private var afterSave: () -> Unit = {}
    private var afterPut: () -> Unit = {}
    private var beforePut: () -> Unit = {}

    private fun transfer() = OfflineDavTransfer(book, grant::checkActive, {
        reads++
        beforeRead()
        remote
    }, { row, fields ->
        writes++
        assertEquals(OfflineMark.Verify, current!!.changes.single().mark)
        assertEquals(path, row.href)
        assertEquals(original.etag, row.etag)
        assertEquals(mapOf("FN" to "Sommer"), fields)
        beforePut()
        remote = listOf(card("Sommer", "\"two\""))
        afterPut()
    }, { old, next ->
        saves++
        beforeSave()
        check(current?.revision == old?.revision)
        current = next
        afterSave()
    }, { ++clock })

    @Test fun savesBeforeSendingAndConfirmsByCheckingTheStoredFieldsOnTheServer() {
        val updated = transfer().send(edited, path)
        assertSame(updated, current)
        assertEquals(422L, updated.refreshedAt)
        assertEquals("Sommer", updated.resources.single().document.field("FN"))
        assertTrue(updated.changes.isEmpty())
        assertEquals(2, reads)
        assertEquals(1, writes)
        assertEquals(2, saves)
        assertThrows(IllegalStateException::class.java) { transfer().send(edited, path) }
        assertEquals(1, writes)
    }

    @Test fun anInterruptedReplyLeavesVerificationOnDiskAndNoReplayAfterReload() {
        afterPut = { throw IOException() }
        assertThrows(IOException::class.java) { transfer().send(edited, path) }
        assertEquals(1, writes)
        assertEquals(1, reads)
        val stored = current!!
        assertEquals(OfflineMark.Verify, stored.changes.single().mark)
        assertThrows(IllegalArgumentException::class.java) { transfer().send(stored, path) }
        assertEquals(1, reads)
        val confirmed = transfer().refresh(stored)
        assertTrue(confirmed.changes.isEmpty())
        assertEquals("Sommer", confirmed.resources.single().document.field("FN"))
        assertEquals(1, writes)
    }

    @Test fun listingCannotCreateAnImplicitRetryAfterAnUnsentRequest() {
        beforePut = { throw IOException() }
        assertThrows(IOException::class.java) { transfer().send(edited, path) }
        assertEquals(OfflineMark.Verify, current!!.changes.single().mark)
        val again = transfer().refresh(current)
        assertEquals(OfflineMark.Ready, again.changes.single().mark)
        assertEquals(1, writes)
        beforePut = {}
        assertTrue(transfer().send(again, path).changes.isEmpty())
        assertEquals(2, writes)
    }

    @Test fun brokenOrPartialReadsCannotDropTheOldSnapshotOrTheVerificationMarker() {
        beforeRead = { throw IOException() }
        assertThrows(IOException::class.java) { transfer().refresh(edited) }
        assertSame(edited, current)
        assertThrows(IOException::class.java) { transfer().send(edited, path) }
        assertEquals(0, writes)
        assertEquals(0, saves)
        beforeRead = {}
        afterPut = { remote = remote + remote }
        assertThrows(IllegalArgumentException::class.java) { transfer().send(edited, path) }
        assertEquals(OfflineMark.Verify, current!!.changes.single().mark)
        assertEquals(1, writes)
    }

    @Test fun refusesToWriteWhenTheMarkerFailsOrTheRevisionChanged() {
        beforeSave = { throw IOException() }
        assertThrows(IOException::class.java) { transfer().send(edited, path) }
        assertSame(edited, current)
        beforeSave = {}
        current = null
        assertThrows(IllegalStateException::class.java) { transfer().send(edited, path) }
        assertNull(current)
        assertEquals(0, writes)
    }

    @Test fun aMatchingResultOrConcurrentEditNeedsNoWrite() {
        remote = listOf(card("Elsewhere", "\"two\""))
        val conflicted = transfer().send(edited, path)
        assertEquals(OfflineMark.Conflict, conflicted.changes.single().mark)
        assertEquals("Sommer", conflicted.changes.single().title)
        assertEquals("Elsewhere", conflicted.resources.single().document.field("FN"))
        assertThrows(IllegalArgumentException::class.java) { transfer().send(conflicted, path) }
        current = edited
        remote = listOf(card("Sommer", "\"three\""))
        assertTrue(transfer().send(edited, path).changes.isEmpty())
        assertEquals(0, writes)
    }

    @Test fun aPreconditionFailureReadsTheOtherVersionAndLeavesTheLocalTextIntact() {
        beforePut = {
            remote = listOf(card("External", "\"other\""))
            throw DavConflict()
        }
        val checked = transfer().send(edited, path)
        assertEquals("External", checked.resources.single().document.field("FN"))
        assertEquals("Sommer", checked.changes.single().title)
        assertEquals(OfflineMark.Conflict, checked.changes.single().mark)
        assertEquals(1, writes)
        assertEquals(2, reads)
    }

    @Test fun lockDuringTheReadStopsStorageAndUpload() {
        beforeRead = grant::revoke
        assertThrows(CancellationException::class.java) { transfer().send(edited, path) }
        assertSame(edited, current)
        assertEquals(0, saves)
        assertEquals(0, writes)
        assertThrows(CancellationException::class.java) { transfer().refresh(edited) }
        assertEquals(1, reads)
    }

    @Test fun lockAfterTheVerificationMarkerStopsTheNextRequest() {
        afterSave = grant::revoke
        assertThrows(CancellationException::class.java) { transfer().send(edited, path) }
        assertEquals(OfflineMark.Verify, current!!.changes.single().mark)
        assertEquals(0, writes)
    }

    @Test fun aLostReceiptIsResolvedEvenAfterTheServerAddsAnOrganizer() {
        val events = OfflineDavBook(url, DavKind.Event)
        val address = url + "meeting.ics"
        val source = newDav(DavKind.Event, mapOf("SUMMARY" to "Review", "DTSTART" to "2027-02-02"))
        fun meeting(value: String, etag: String) = DavResource(address, etag, DavDocument(value, DavKind.Event))
        var rows = listOf(meeting(source, "\"one\""))
        var state = events.edit(events.refresh(null, rows, 100), address, "Planning", "")
        var requests = 0
        fun sync() = OfflineDavTransfer(events, {}, { rows }, { before, patch ->
            requests++
            val updated = before.document.render(patch).replace("END:VEVENT",
                "ORGANIZER:mailto:owner@example.test\r\nEND:VEVENT")
            rows = listOf(meeting(updated, "\"two\""))
            throw IOException()
        }, { _, next -> state = next })
        assertThrows(IOException::class.java) { sync().send(state, address) }
        assertEquals(OfflineMark.Verify, state.changes.single().mark)
        val checked = sync().refresh(state)
        assertTrue(checked.changes.isEmpty())
        assertFalse(events.canEdit(checked, address))
        assertEquals("mailto:owner@example.test", checked.resources.single().document.field("ORGANIZER"))
        assertEquals(1, requests)
    }

    @Test fun ambiguousMatchingFieldsCannotResolveAnUncertainWrite() {
        val pending = book.verifying(edited, path)
        val ambiguous = original.document.raw.replace("FN:Erika", "FN:Sommer\r\nFN:Other")
        val item = DavResource(path, "\"other\"", DavDocument(ambiguous, DavKind.Contact))
        val checked = book.refresh(pending, listOf(item), 5)
        assertEquals(OfflineMark.Conflict, checked.changes.single().mark)
    }

    @Test fun lockAfterPutStopsTheFollowUpAndKeepsVerificationRequired() {
        afterPut = grant::revoke
        assertThrows(CancellationException::class.java) { transfer().send(edited, path) }
        assertEquals(OfflineMark.Verify, current!!.changes.single().mark)
        assertEquals(1, reads)
        assertEquals(1, writes)
        assertEquals(1, saves)
    }
}
