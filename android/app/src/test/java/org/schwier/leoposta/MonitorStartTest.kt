package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class MonitorStartTest {
    @Test fun preparesBeforeDispatchAndPromotesBeforeDoingAnyOtherWork() {
        val events = mutableListOf<String>()
        val handoff = MonitorStart<Any>()
        val notice = Any()
        handoff.request({ events.add("channels and actions"); notice }) { events.add("dispatch") }
        handoff.request({ error("duplicate preparation") }) { error("duplicate dispatch") }
        val published = handoff.promote({ error("already prepared") }) {
            assertSame(notice, it)
            events.add("foreground")
        }
        assertSame(notice, published)
        handoff.stopActive { events.add("stop") }
        assertEquals(listOf("channels and actions", "dispatch", "foreground", "stop"), events)
    }

    @Test fun aQuickStopCannotRemoveAnUnpromotedForegroundService() {
        val events = mutableListOf<String>()
        val handoff = MonitorStart<String>()
        handoff.request({ "private" }) { events.add("dispatch") }
        handoff.stopActive { fail("foreground launch still pending") }
        handoff.promote({ error("lost notification") }) { events.add(it) }
        handoff.stopActive { events.add("stop") }
        assertEquals(listOf("dispatch", "private", "stop"), events)
    }

    @Test fun deniedOrFailedLaunchLeavesNoPendingStatus() {
        val handoff = MonitorStart<String>()
        assertThrows(IllegalArgumentException::class.java) {
            handoff.request({ throw IllegalArgumentException() }) { fail() }
        }
        assertThrows(IllegalStateException::class.java) {
            handoff.request({ "first" }) { throw IllegalStateException() }
        }
        var stops = 0
        handoff.stopActive { stops++ }
        handoff.request({ "next" }) {}
        assertThrows(SecurityException::class.java) {
            handoff.promote({ error("lost notification") }) {
                assertEquals("next", it)
                throw SecurityException()
            }
        }
        handoff.stopActive { stops++ }
        assertEquals(2, stops)
        handoff.request({ "retry" }) {}
        assertEquals("retry", handoff.promote({ error("lost retry") }) {})
    }

    @Test fun recreatedProcessRebuildsTheNotificationAndLaterStartsUseFreshActions() {
        val handoff = MonitorStart<String>()
        val events = mutableListOf<String>()
        handoff.promote({ "restored" }) { events.add(it) }
        handoff.request({ "fresh" }) { events.add("restart") }
        handoff.promote({ error("lost restart") }) { events.add(it) }
        assertEquals(listOf("restored", "restart", "fresh"), events)
    }

    @Test fun anOlderFolderLoadOrFailedLoginCannotEndTheNextLaunch() {
        val handoff = MonitorStart<String>()
        val stops = mutableListOf<Int>()
        var latest = 1
        fun stop(id: Int) {
            if (handoff.current(id, latest)) stops.add(id)
        }
        handoff.request({ "one" }) {}
        handoff.promote({ error("missing start") }) {}
        assertTrue(handoff.current(1, latest))
        handoff.request({ "two" }) {}
        stop(1)
        latest = 2
        handoff.promote({ error("missing restart") }) {}
        stop(1)
        stop(2)
        assertEquals(listOf(2), stops)
    }

    @Test fun recheckAuthorisationAndTheTargetGenerationBeforeAccessingMail() {
        val handoff = MonitorStart<String>()
        var latest = 1
        var enabled = true
        var permission = true
        var checks = 0
        fun ready() = handoff.permitted(1, { latest }, { enabled }) { checks++; permission }
        assertTrue(ready())
        permission = false
        assertFalse(ready())
        enabled = false
        permission = true
        assertFalse(ready())
        assertEquals(2, checks)
        enabled = true
        assertFalse(handoff.permitted(1, { latest }, { enabled }) {
            latest = 2
            true
        })
        assertFalse(ready())
        assertEquals(2, checks)
    }

    @Test fun savingEvenTheSameFolderChoiceInvalidatesEarlierAuthenticationFailuresForThatAccountOnly() {
        val choices = MonitorSelections()
        val folders = setOf("INBOX")
        val first = choices.read("first", folders)
        val other = choices.read("other", folders)
        assertTrue(choices.current("first", first))
        assertTrue(choices.current("other", other))
        assertFalse(choices.current("first", other))
        choices.invalidate("first")
        val next = choices.read("first", folders)
        assertEquals(first.folders, next.folders)
        assertFalse(choices.current("first", first))
        assertTrue(choices.current("other", other))
        assertTrue(choices.current("first", next))
        choices.invalidate("first")
        assertFalse(choices.current("first", next))
    }

    @Test fun anOutstandingStartPreventsStaleFailureWrites() {
        val handoff = MonitorStart<String>()
        val saved = mutableListOf<Int>()
        var latest = 1
        fun save(id: Int) = handoff.commit(id, { latest }) { saved.add(id) }
        assertTrue(save(1))
        handoff.request({ "next" }) {}
        assertFalse(save(1))
        latest = 2
        handoff.promote({ error("notification missing") }) {}
        assertFalse(save(1))
        assertTrue(save(2))
        assertEquals(listOf(1, 2), saved)
    }

    @Test fun stoppingTheCatchUpJobInvalidatesPendingFailureWritesAndOldCompletionCannotCancelANewJob() {
        val runs = MonitorJobs<Any> { 419 }
        val first = Any()
        val second = Any()
        runs.begin(first)
        assertTrue(runs.active(first))
        assertTrue(runs.end(first))
        assertFalse(runs.commit(first) { fail("cancelled job") })
        runs.begin(second)
        assertFalse(runs.end(first))
        assertFalse(runs.commit(first) { fail("replaced job") })
        assertTrue(runs.active(second))
        var writes = 0
        assertTrue(runs.commit(second) {
            assertTrue(Thread.holdsLock(runs))
            writes++
        })
        runs.clear()
        assertFalse(runs.commit(second) { fail("service already stopped") })
        assertEquals(1, writes)
    }

    @Test fun androidStopsTheActiveJobWithANewCopyOfItsParameters() {
        class Params(val jobId: Int)
        val runs = MonitorJobs<Params> { it.jobId }
        val started = Params(419)
        runs.begin(started)
        assertFalse(runs.stop(Params(420)))
        assertTrue(runs.active(started))
        assertTrue(runs.stop(Params(419)))
        assertFalse(runs.active(started))
        assertFalse(runs.commit(started) { fail("stopped job") })
        val next = Params(419)
        runs.begin(next)
        assertFalse(runs.end(started))
        assertTrue(runs.active(next))
        assertTrue(runs.end(next))
        assertFalse(runs.stop(Params(419)))
    }
}
