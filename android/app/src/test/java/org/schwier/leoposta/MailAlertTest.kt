package org.schwier.leoposta

import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class MailAlertTest {
    private val first = Account("a@example.test", "test", "imap.example.test", "smtp.example.test")
    private val second = first.copy(email = "b@example.test")
    private val work = "INBOX.Über/#+&"
    private val key = monitorKey(second, work)

    @Test fun replacementKeepsOnlyTheFolderTag() {
        val old = AlertRecord.issue()
        val updated = AlertRecord.issue(AlertRecord.parse(old.encode()))
        val other = AlertRecord.issue()
        assertEquals(old.tag, updated.tag)
        assertEquals(5, setOf(old.tag, old.ticket, updated.ticket, other.tag, other.ticket).size)
        assertEquals("${updated.tag}:${updated.ticket}", updated.encode())
        assertFalse(updated.toString().contains(updated.ticket))
        assertFalse(updated.toString().contains(updated.tag))
        val inbox = monitorKey(second, "INBOX")
        val records = mapOf(key to updated.encode(), inbox to other.encode())
        assertEquals(key, AlertRecord.lookup(records, updated.ticket))
        assertEquals(inbox, AlertRecord.lookup(records, other.ticket))
        assertNull(AlertRecord.lookup(records, old.ticket))
        assertNull(AlertRecord.lookup(records + (inbox to updated.encode()), updated.ticket))
    }

    @Test fun onlyCanonicalTicketsAndRecords() {
        val ticket = "abcdef01-2345-4678-9012-abcdef012345"
        val tag = AlertRecord.issue().tag
        assertTrue(AlertRecord.valid(ticket))
        assertFalse(AlertRecord.valid(null))
        for (invalid in listOf(first.email, "", ticket.uppercase(), ticket.drop(1), "$ticket\n", "$ticket:")) {
            assertFalse(AlertRecord.valid(invalid))
            assertNull(AlertRecord.parse("$tag:$invalid"))
            assertNull(AlertRecord.parse("$invalid:$ticket"))
            assertNull(AlertRecord.lookup(mapOf(key to "$tag:$invalid"), invalid))
        }
        assertNull(AlertRecord.parse(null))
        assertNull(AlertRecord.parse(7))
        assertNull(AlertRecord.parse(ticket))
        assertNull(AlertRecord.parse("$ticket:$ticket"))
    }

    @Test fun resolveOnlyCurrentUniqueSelections() {
        val accounts = listOf(first, second)
        val target = selectedAlert(key, accounts) {
            if (it == first) error("unavailable")
            setOf("INBOX", work)
        }
        assertSame(second, target?.account)
        assertEquals(work, target?.folder)
        assertFalse(target.toString().contains(work))
        assertFalse(target.toString().contains(second.email))
        assertNull(selectedAlert(key, listOf(first)) { setOf(work) })
        assertNull(selectedAlert(key, accounts) { setOf("INBOX") })
        assertNull(selectedAlert(key, accounts + second.copy(password = "other")) { setOf(work) })
        assertNull(selectedAlert(monitorKey(second, " "), accounts) { setOf(" ") })
        assertNull(selectedAlert(first.email, accounts) { setOf(work) })
    }

    @Test(expected = CancellationException::class)
    fun cancelledLookupStopsImmediately() {
        selectedAlert(key, listOf(first, second)) { throw CancellationException() }
    }

    @Test fun onlyAnExplicitRequestCanSelectAFolderAndItCanBeCancelled() {
        val launch = AlertLaunch()
        val a = AlertRecord.issue().ticket
        val b = AlertRecord.issue().ticket
        launch.capture(null, a)
        assertNull(launch.ticket)
        launch.capture(AlertLaunch.ACTION, second.email)
        assertNull(launch.ticket)
        launch.capture(AlertLaunch.ACTION, a)
        assertEquals(a, launch.ticket)
        launch.capture(AlertLaunch.ACTION, b)
        assertFalse(launch.finish(a))
        assertEquals(b, launch.ticket)
        assertTrue(launch.finish(b))
        assertNull(launch.ticket)
        assertFalse(launch.finish(b))
        launch.capture(AlertLaunch.ACTION, a)
        launch.cancel()
        assertNull(launch.ticket)
        launch.capture(AlertLaunch.ACTION, a)
        launch.capture("android.intent.action.MAIN", null)
        assertNull(launch.ticket)
    }

    @Test fun onlyAnIdleMailboxCanChangeDestination() {
        fun allowed(page: Page = Page.Inbox, mailbox: Boolean = true, busy: Boolean = false,
                    sending: Boolean = false, moving: Boolean = false, restoring: Boolean = false,
                    undo: Boolean = false, inboxAction: Boolean = false) =
            canNavigateAlert(page, mailbox, busy, sending, moving, restoring, undo, inboxAction)
        assertTrue(allowed())
        assertTrue(allowed(Page.Folders))
        for (page in listOf(Page.Write, Page.Move, Page.Reader, Page.Setup)) assertFalse(allowed(page))
        assertFalse(allowed(mailbox = false))
        assertFalse(allowed(busy = true))
        assertFalse(allowed(sending = true))
        assertFalse(allowed(moving = true))
        assertFalse(allowed(restoring = true))
        assertFalse(allowed(undo = true))
        assertFalse(allowed(inboxAction = true))
    }

    @Test fun unavailableMonitoringCannotResolveAFolder() {
        val accounts = listOf(first, second)
        fun resolve(enabled: Boolean = true, allowed: Boolean = true, paused: Boolean = false) =
            eligibleAlert(key, accounts, enabled, allowed, { it == second && paused }) {
                check(enabled && allowed && !(it == second && paused))
                setOf(work)
            }
        assertSame(second, resolve()?.account)
        assertNull(resolve(enabled = false))
        assertNull(resolve(allowed = false))
        assertNull(resolve(paused = true))
    }
}
