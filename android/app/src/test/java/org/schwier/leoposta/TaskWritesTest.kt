package org.schwier.leoposta

import java.util.concurrent.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class TaskWritesTest {
    private val master = DavResource("main.ics", "\"v1\"", taskSamples().first().second)
    private fun child(index: Int): DavResource {
        val raw = fileWire(listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VTODO", "UID:item-$index", "SUMMARY:Step $index",
            "RELATED-TO:plant-care", "STATUS:COMPLETED", "END:VTODO", "END:VCALENDAR"))
        return DavResource("step-$index.ics", "\"$index\"", DavDocument(raw, DavKind.Task))
    }

    private val saved = listOf(master, child(1), child(2))
    private val steps = TaskSteps(saved)
    private val complete = mapOf("STATUS" to "COMPLETED")

    private val account = Account("reader@example.test", "fixture", "imap.example.test", "smtp.example.test")
    private val login = DavLogin("https://dav.example.test/garden/", "reader", "fixture")
    private val elsewhere = DavLogin("https://dav.example.test/lists/", "reader", "fixture")

    @Test fun interruptionAfterAConfirmedParentRequiresCheckingOnlyThisList() = runBlocking {
        val session = TaskWriteSession()
        val grant = DavAccess()
        var writes = 0
        try {
            session.submit(account, login) {
                assertTrue(session.writing)
                assertNull(session.submit(account, login) { error("Repeated write") })
                writeTask(steps, master, complete, grant::checkActive) { row, _ ->
                    assertSame(master, row)
                    writes++
                    grant.revoke()
                }
            }
            fail("Missing cancellation")
        } catch (_: CancellationException) {
            assertFalse(session.writing)
        }
        assertEquals(1, writes)
        val review = requireNotNull(session.pending(account, login))
        assertNull(session.pending(account, elsewhere))
        val other = Account("other@example.test", "fixture", "imap.example.test", "smtp.example.test")
        assertNull(session.pending(other, login))
        assertNull(session.submit(account, login) { error("Unconfirmed parent sent again") })
        session.confirm(review)
        assertNull(session.pending(account, login))
        val partial = session.submit(account, login) {
            writeTask(steps, master, complete, {}) { row, _ ->
                if (row === saved.last()) throw DavConflict()
            }
        }
        assertTrue(requireNotNull(partial).notice().contains("1 Schritt nicht bestätigt"))
        session.confirm(review)
        assertNotNull(session.pending(account, login))
    }

    @Test fun onlyUnknownOutcomesAndPartialResultsLeaveAReview() = runBlocking {
        val session = TaskWriteSession()
        for (error in listOf(DavConflict(), IllegalArgumentException(), java.io.IOException())) {
            try {
                session.submit(account, login) { throw error }
                fail("Expected failure")
            } catch (e: Exception) {
                assertSame(error, e)
            }
            assertFalse(session.writing)
            assertEquals(error is java.io.IOException, session.pending(account, login) != null)
        }
        session.submit(account, elsewhere) {
            writeTask(steps, master, complete, {}) { _, _ -> }
        }
        assertNull(session.pending(account, elsewhere))
        assertNotNull(session.pending(account, login))
    }

    @Test fun expiredAccessCannotWriteAParentOrContinueWithChildren() {
        for (limit in 0..2) {
            val grant = DavAccess()
            var writes = 0
            if (limit == 0) grant.revoke()
            assertThrows(CancellationException::class.java) {
                writeTask(steps, master, complete, grant::checkActive) { _, _ ->
                    if (++writes == limit) grant.revoke()
                }
            }
            assertEquals(limit, writes)
        }
    }

    @Test fun successfulAdvanceAndARefusedChildNeverReplayTheParent() {
        val seen = mutableListOf<String>()
        val report = writeTask(steps, master, complete, {}) { old, update ->
            seen.add(requireNotNull(old).etag)
            val doc = DavDocument(requireNotNull(update).wire, DavKind.Task)
            assertFalse(taskDone(doc))
            if (old === master) assertEquals("2026-02-10", doc.field("DUE"))
            if (old === saved[1]) throw DavConflict()
        }
        assertEquals(saved.map { it.etag }, seen)
        assertTrue(report.advanced)
        assertEquals(StepResult(1, 1), report.steps)
    }

    @Test fun aConflictCannotDeleteStepsOrCommitAnUnconfirmedParent() {
        for (change in listOf(complete, null)) {
            var attempts = 0
            assertThrows(DavConflict::class.java) {
                writeTask(steps, master, change, {}) { old, update ->
                    assertSame(master, old)
                    assertEquals(change == null, update == null)
                    attempts++
                    throw DavConflict()
                }
            }
            assertEquals(1, attempts)
        }
    }

    @Test fun aFinalOccurrenceDoesNotReopenSteps() {
        val final = DavResource(master.href, master.etag, DavDocument(master.document.raw.replace("COUNT=4", "COUNT=1"), DavKind.Task))
        val seen = mutableListOf<DavResource?>()
        val report = writeTask(TaskSteps(listOf(final, child(1))), final, complete, {}) { old, update ->
            seen.add(old)
            assertTrue(taskDone(DavDocument(requireNotNull(update).wire, DavKind.Task)))
        }
        assertEquals(listOf(final), seen)
        assertFalse(report.advanced)
        assertEquals(StepResult(0, 0), report.steps)
    }

    @Test fun staleTargetsAndOverlargeCascadesAreRefusedBeforeAnyRequest() {
        val vanished = TaskSteps(emptyList())
        val many = TaskSteps(listOf(master) + (1..101).map(::child))
        var sent = 0
        for (group in listOf(vanished, many)) for (edit in listOf(complete, null)) {
            assertThrows(IllegalArgumentException::class.java) {
                writeTask(group, master, edit, {}) { _, _ -> sent++ }
            }
        }
        val step = mapOf(taskParentKey to "plant-care", "SUMMARY" to "New")
        assertThrows(IllegalArgumentException::class.java) {
            writeTask(vanished, null, step, {}) { _, _ -> sent++ }
        }
        assertEquals(0, sent)
        writeTask(steps, null, step, {}) { old, update ->
            assertNull(old)
            assertEquals("plant-care", DavDocument(requireNotNull(update).wire, DavKind.Task).field("RELATED-TO"))
            sent++
        }
        assertEquals(1, sent)
    }
}
