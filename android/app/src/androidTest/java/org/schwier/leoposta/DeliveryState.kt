package org.schwier.leoposta

import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test

class DeliveryTransferTest {
    @Test fun delayedDuplicateFailsTheRecoveryProofEvenWhenTheComposeDraftIsGone() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val account = Account("delivery-proof@example.test", "fixture", "localhost", "localhost", 19996, 19467)
        val draft = Draft("dest@example.test", "already submitted", "body", null, null, emptyList(), false)
        check(Vault.accounts(context).isEmpty())
        requireEmptyOutbox(context, account)
        try {
            Vault.replace(context, listOf(account))
            Outbox.queue(context, account, draft, System.currentTimeMillis() + 86400000L)
            assertNull(DraftStore(context).read(account))
            assertThrows(IllegalStateException::class.java) { requireEmptyOutbox(context, account) }
        } finally {
            Outbox.remove(context, account)
            Vault.replace(context, emptyList())
        }
        requireEmptyOutbox(context, account)
    }

    @Test fun persistedJobCanBeWithdrawnWithoutDelivery() {
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        val a = Account("queued@example.test", "fixture", "imap.example.test", "smtp.example.test")
        val draft = Draft("dest@example.test", "test", "local draft", null, null, emptyList(), false)
        val store = DraftStore(c)
        val jobs = c.getSystemService(android.app.job.JobScheduler::class.java)
        check(Vault.accounts(c).isEmpty())
        try {
            Vault.replace(c, listOf(a))
            store.save(a, draft)
            val due = System.currentTimeMillis() + 86400000L
            val token = Outbox.queueFromCompose(c, a, draft, due)
            val job = jobs.allPendingJobs.single { it.extras.getString("token") == token }
            assertTrue(job.isPersisted)
            assertNull(store.read(a))
            assertTrue(Outbox.dispatch(c, token))
            assertEquals(due, Outbox.list(c, a).single().due)
            Outbox.undo(c, a, token)
            assertFalse(Outbox.dispatch(c, token))
            assertTrue(Outbox.list(c, a).isEmpty())
            assertNull(jobs.getPendingJob(job.id))
            assertEquals("local draft", store.read(a)?.body)
        } finally {
            Outbox.remove(c, a)
            store.delete(a)
            Vault.replace(c, emptyList())
        }
    }

    @Test fun schedulingAndUndoSurviveBothSidesOfOwnershipCommit() {
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        val a = Account("delivery@example.invalid", "fixture", "imap.example.invalid", "smtp.example.invalid")
        val b = a.copy(email = "other@example.invalid")
        val token = monitorKey(a, "scheduled") + ".fixture"
        val draft = Draft("dest@example.invalid", "subject", "body", null, null, emptyList(), false, richText = true)
        val index = c.getSharedPreferences("scheduled", 0)
        check(Vault.accounts(c).isEmpty())
        check(!index.contains(token))
        val compose = DraftStore(c)
        val slot = DraftStore(c, "scheduled-$token")
        try {
            Vault.replace(c, listOf(a, b))
            compose.save(b, draft)
            slot.save(a, draft)
            compose.stageTransfer(a, draft, token, undo = false)
            assertTrue(checkNotNull(DraftStore(c).read(a)).richText)
            assertTrue(index.edit().putLong(token, Long.MAX_VALUE).commit())
            assertNull(DraftStore(c).read(a))
            assertEquals("body", checkNotNull(compose.read(b)).body)
            assertThrows(IllegalArgumentException::class.java) { Outbox.undo(c, b, token) }
            compose.clearTransfer(a, token)
            compose.save(a, draft)
            assertThrows(IllegalStateException::class.java) { Outbox.undo(c, a, token) }
            assertTrue(index.contains(token))
            compose.delete(a)
            Outbox.undo(c, a, token)
            assertFalse(index.contains(token))
            assertTrue(checkNotNull(DraftStore(c).read(a)).richText)
            assertNull(slot.read(a))
        } finally {
            index.edit().remove(token).commit()
            slot.delete(a)
            compose.delete(a)
            compose.delete(b)
            Vault.replace(c, emptyList())
        }
    }
}
