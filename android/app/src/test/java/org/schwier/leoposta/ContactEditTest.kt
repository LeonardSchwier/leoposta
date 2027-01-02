package org.schwier.leoposta

import java.util.Base64
import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.cancel
import org.junit.Assert.*
import org.junit.Test

class ContactEditTest {
    private val a = Account("one@example.test", "mail-secret", "imap.example.test", "smtp.example.test")
    private val login = DavLogin("https://dav.example.test/people/", "one", "dav-secret")
    private val path = "content://picker.example.test/selected/picture"
    private val photo = ContactPhoto.from("image/png", Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQt38AAAHvAU+2SW4YAAAAAElFTkSuQmCC"))

    private val edits = ContactEditSession().apply { unlocked() }
    private fun create() = edits.open(a, login, null, mapOf("FN" to "Name", "EMAIL" to "b@example.test"))
    private fun start(draft: ContactDraft): PhotoTicket {
        val ticket = requireNotNull(edits.choose(draft))
        assertTrue(edits.launch(ticket))
        assertFalse(edits.launch(ticket))
        assertNull(edits.choose(draft))
        return ticket
    }

    @Test fun previousUnlockCannotReadASelectionOrWriteAfterTheActivityStopped() {
        val draft = create()
        val first = requireNotNull(edits.access)
        val ticket = start(draft)
        edits.lock()
        edits.complete(ticket, path)
        assertNull(edits.claim(draft, a, login, first))
        assertSame(draft, edits.current)
        edits.unlocked()
        assertNull(edits.claim(draft, a, login, first))
        val next = requireNotNull(edits.access)
        assertEquals(path, edits.claim(draft, a, login, next))
        edits.lock()
        assertFalse(edits.finishImage(draft, photo))
        assertSame(ContactPhotoEdit.Keep, draft.photo)
        assertFalse(edits.beginSave(draft, a, login))
        edits.unlocked()
        val queue = ArrayDeque<Runnable>()
        val paused = CoroutineScope(object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) { queue.add(block) }
        })
        var calls = 0
        edits.submit(paused, draft, a, login) { calls++ }
        edits.lock()
        edits.unlocked()
        while (queue.isNotEmpty()) queue.removeFirst().run()
        assertEquals(0, calls)
        assertTrue(draft.editable)
        paused.cancel()
    }

    @Test fun stopBeforeCoroutineStartsLeavesEditorUsableAndNeverCallsProvider() {
        val queue = ArrayDeque<Runnable>()
        val paused = object : CoroutineDispatcher() {
            override fun dispatch(context: CoroutineContext, block: Runnable) { queue.add(block) }
        }
        val slot = CoroutineScope(paused)
        val draft = create()
        var calls = 0
        edits.submit(slot, draft, a, login) { calls++ }
        assertTrue(queue.isNotEmpty())
        slot.cancel()
        while (queue.isNotEmpty()) queue.removeFirst().run()
        assertEquals(0, calls)
        assertTrue(draft.editable)
        assertTrue(edits.close(draft))
    }

    @Test fun resultWaitsForUnlockAndIsClaimedJustOnce() {
        val draft = create()
        draft.fields["FN"] = "Example"
        val ticket = start(draft)
        edits.complete(ticket, path)
        assertNull(edits.claim(draft, a, login, null))
        assertFalse(draft.editable)
        assertEquals(path, edits.claim(draft, a, login, edits.access))
        assertNull(edits.claim(draft, a, login, edits.access))
        assertFalse(draft.editable)
        assertFalse(edits.beginSave(draft, a, login))
        assertTrue(edits.finishImage(draft, photo))
        assertSame(photo, (draft.photo as ContactPhotoEdit.Replace).photo)
        assertEquals("Example", draft.fields["FN"])
        assertTrue(draft.editable)
        assertTrue(edits.beginSave(draft, a, login))
        assertFalse(edits.beginSave(draft, a, login))
        assertNull(edits.choose(draft))
        assertFalse(edits.close(draft))
        assertTrue(edits.saved(draft))
        assertNull(edits.current)
        assertFalse(edits.finishImage(draft, photo))
    }

    @Test fun cancelledMalformedAndLateImagesNeverReplaceTheNextContact() {
        val draft = create()
        for (invalid in listOf(null, "file:///tmp/test", "content:opaque", "content://name@host/file",
            "https://example.test/a", "content://host/" + "a".repeat(8192))) {
            val ticket = start(draft)
            edits.complete(ticket, invalid)
            assertTrue(draft.editable)
            assertTrue(draft.feedback.isNotBlank())
            assertSame(ContactPhotoEdit.Keep, draft.photo)
            assertNull(edits.claim(draft, a, login, edits.access))
        }
        val ticket = start(draft)
        assertTrue(edits.close(draft))
        val next = create()
        val second = start(next)
        edits.complete(ticket, path)
        assertNull(edits.claim(next, a, login, edits.access))
        assertFalse(edits.close(draft))
        assertSame(second, edits.picker)
        edits.complete(second, path)
        assertEquals(path, edits.claim(next, a, login, edits.access))
        assertTrue(edits.close(next))
        val replacement = create()
        assertFalse(edits.finishImage(next, photo))
        assertSame(ContactPhotoEdit.Keep, replacement.photo)
        assertEquals("Name", replacement.fields["FN"])
    }

    @Test fun wrongOwnerOrCollectionClosesWithoutWriting() {
        for ((account, dav) in listOf(
            a.copy(email = "other@example.test") to login,
            a.copy(imapPort = 9999) to login,
            a to login.copy(user = "different"),
            a to login.copy(url = "https://dav.example.test/other/"),
        )) {
            val draft = create()
            edits.complete(start(draft), path)
            assertNull(edits.claim(draft, account, dav, edits.access))
            assertNull(edits.current)
            val another = create()
            assertFalse(edits.beginSave(another, account, dav))
            assertNull(edits.current)
        }
        val draft = create()
        assertFalse(edits.matches(draft, a, null))
        assertFalse(edits.matches(draft, a, login.copy(url = "https://dav.example.test/calendar/")))
        for (text in listOf(draft.toString(), edits.toString(), start(draft).toString())) {
            for (privateValue in listOf(a.email, a.password, login.url, login.password, "b@example.test", path))
                assertFalse(text.contains(privateValue))
        }
    }

    @Test fun rejectedInputKeepsTheOldPhotoAndUncertainWritesCannotRepeat() {
        val draft = create()
        edits.complete(start(draft), path)
        assertEquals(path, edits.claim(draft, a, login, edits.access))
        assertTrue(edits.finishImage(draft, photo))
        edits.complete(start(draft), path)
        assertEquals(path, edits.claim(draft, a, login, edits.access))
        assertTrue(edits.finishImage(draft, null))
        assertSame(photo, (draft.photo as ContactPhotoEdit.Replace).photo)
        assertTrue(draft.feedback.isNotBlank())
        draft.removePhoto()
        assertSame(ContactPhotoEdit.Remove, draft.photo)
        assertTrue(edits.beginSave(draft, a, login))
        edits.saveFailed(draft, "Invalid date", retry = true)
        assertTrue(draft.editable)
        assertTrue(edits.beginSave(draft, a, login))
        edits.saveFailed(draft, "Check server", retry = false)
        assertEquals("Check server", draft.feedback)
        assertFalse(edits.beginSave(draft, a, login))
        assertFalse(draft.editable)
        assertTrue(edits.close(draft))
    }

    @Test fun rowsKeepOriginalSlotsWhenAnotherAddressIsRemoved() {
        val card = DavDocument("BEGIN:VCARD\nVERSION:3.0\nUID:u\nFN:Test\n" +
            "EMAIL;TYPE=HOME:b@example.test\nEMAIL;TYPE=WORK:b@example.test\nTEL:111\nEND:VCARD\n", DavKind.Contact)
        val draft = edits.open(a, login, DavResource("u.vcf", "\"v1\"", card), emptyMap())
        assertEquals(listOf("EMAIL", "EMAIL#1"), draft.rows("EMAIL"))
        draft.removeRow("EMAIL")
        assertEquals(listOf("EMAIL#1"), draft.rows("EMAIL"))
        assertEquals("", draft.fields["EMAIL"])
        assertEquals("b@example.test", draft.fields["EMAIL#1"])
        draft.addRow("TEL")
        assertEquals(listOf("TEL", "TEL#1"), draft.rows("TEL"))
        draft.removeRow("TEL#1")
        draft.removeRow("TEL")
        assertEquals(listOf("TEL"), draft.rows("TEL"))
        assertEquals("", draft.fields["TEL"])
        repeat(40) { draft.addRow("TEL") }
        assertEquals(33, draft.rows("TEL").size)
    }
}
