package org.schwier.leoposta

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test

class DraftStoreTest {
    @Test fun interruptedDeliveryRequiresReviewAndRetainsReplyAndFiles() {
        val ctx = InstrumentationRegistry.getInstrumentation().targetContext
        val account = Account("draft@example.test", "fictional", "imap.example.test", "smtp.example.test")
        assertTrue(Vault.accounts(ctx).isEmpty())
        val store = DraftStore(ctx)
        try {
            Vault.replace(ctx, listOf(account))
            val draft = Draft("to@example.test", "Re: Test", "Private text", "Archive", -7L,
                listOf(Upload("sample.txt", byteArrayOf(1, 2))), false, "copy@example.test", "hidden@example.test", "<id@example.test>", "<earlier@example.test>", richText = true)
            store.save(account, draft)
            assertFalse(store.file(account).readFully().decodeToString().contains("Private text"))
            val first = store.beginSend(account, draft)
            val restored = requireNotNull(DraftStore(ctx).read(account))
            assertTrue(restored.uncertain)
            assertEquals(first.id, restored.submission?.id)
            assertFalse(store.file(account).readFully().decodeToString().contains(first.id.toString()))
            assertTrue(restored.richText)
            assertEquals("copy@example.test", restored.cc)
            assertEquals("hidden@example.test", restored.bcc)
            assertEquals("<id@example.test>", restored.messageId)
            assertEquals("<earlier@example.test>", restored.references)
            store.setSignature(account, "Private signature")
            assertEquals("Private signature", DraftStore(ctx).signature(account))
            assertEquals("Archive", restored.folder)
            assertEquals(-7L, restored.uid)
            assertEquals("Private text", restored.body)
            assertEquals("sample.txt", restored.uploads.single().name)
            assertArrayEquals(byteArrayOf(1, 2), restored.uploads.single().bytes)
            assertThrows(IllegalStateException::class.java) { store.beginSend(account, draft) }
            assertThrows(IllegalStateException::class.java) { store.save(account, draft) }
            store.reconcile(account)
            assertFalse(requireNotNull(store.read(account)).uncertain)
            store.save(account, draft)
            val repeated = DraftStore(ctx).beginSend(account, draft)
            assertEquals(first.id, repeated.id)
            assertEquals("<id@example.test>", repeated.draft.messageId)
            store.reconcile(account)
            val edited = Draft(draft.to, draft.subject, "New text", draft.folder, draft.uid, draft.uploads, false,
                draft.cc, draft.bcc, draft.messageId, draft.references, true)
            store.save(account, edited)
            assertNull(requireNotNull(store.read(account)).submission)
            val changed = store.beginSend(account, edited)
            assertNotEquals(first.id, changed.id)
            store.delete(account)
            assertNull(store.read(account))
            val fresh = store.beginSend(account, edited)
            assertNotEquals(changed.id, fresh.id)
            store.delete(account)
            assertNull(store.read(account))
        } finally {
            store.delete(account)
            Vault.replace(ctx, emptyList())
        }
    }
}
