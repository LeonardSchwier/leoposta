package org.schwier.leoposta

import java.io.IOException
import java.time.Instant
import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class InviteConfirmTest {
    private val now = Instant.parse("2027-01-03T10:11:12Z")
    private val login = DavLogin("https://dav.example.test/default/", "user", "password")
    private val event = Invitation.read(inviteFixture().toByteArray(), "REQUEST", "host@example.test", "guest@example.test")
    private val item = MailEvent.of(event)
    private var data: String? = null
    private val history = InviteHistory({ data }, { data = it })
    private var submitted = 0
    private var calendarWrites = 0
    private val calendar = InviteCalendar(login, { emptyList() }) { calendarWrites++ }

    @Test fun losingTheOriginalAtConfirmationStopsMailAndCalendarBeforeEitherIsSubmitted() {
        val plan = calendar.preview(item, false) {}
        for (answer in listOf(InviteAnswer.ACCEPTED, null)) {
            val confirmation = InviteConfirm(item, event, answer, null, plan)
            val result = confirmation.approve(true, history, now, {}, { false }, {}) { submitted++; true }
            assertEquals(InviteResult.Unavailable, result)
            assertEquals(0, submitted)
            assertEquals(0, calendarWrites)
            assertNull(data)
        }
    }

    @Test fun noApprovalAndNoGrantCauseNoWrites() {
        val plan = calendar.preview(item, false) {}
        val confirmation = InviteConfirm(item, event, InviteAnswer.ACCEPTED, null, plan)
        assertThrows(CancellationException::class.java) {
            confirmation.approve(true, history, now, { throw CancellationException() }, { true }, {}) { submitted++; true }
        }
        assertEquals(0, submitted)
        assertEquals(0, calendarWrites)
        assertNull(data)
    }

    @Test fun optingOutOfTheCalendarDoesNotPreventAReplyButPreventsReplay() {
        val plan = calendar.preview(item, false) {}
        val confirmation = InviteConfirm(item, event, InviteAnswer.TENTATIVE, null, plan)
        val result = confirmation.approve(false, history, now, {}, { true }, { error("No calendar approval") }) { submitted++; false }
        assertEquals(InviteStatus.Unfiled, history.find(event)?.status)
        assertEquals(InviteResult.NotRequested, result)
        assertEquals(0, calendarWrites)
        assertThrows(IllegalStateException::class.java) {
            confirmation.approve(true, history, now, {}, { true }, {}) { submitted++; true }
        }
        assertEquals(1, submitted)
    }

    @Test fun smtpLossDoesNotUpdateTheCalendarAndCalendarLossDoesNotRepeatSmtp() {
        val interrupted = InviteConfirm(item, event, InviteAnswer.ACCEPTED, null, calendar.preview(item, false) {})
        assertThrows(IOException::class.java) {
            interrupted.approve(true, history, now, {}, { true }, {}) { submitted++; throw IOException() }
        }
        assertEquals(0, calendarWrites)
        history.review(event, requireNotNull(history.find(event)), true)
        val closer = InviteCalendar(login, { emptyList() }) { calendarWrites++; throw IOException() }
        val reply = InviteConfirm(item, event, InviteAnswer.TENTATIVE, history.find(event), closer.preview(item, false) {})
        assertEquals(InviteResult.Check, reply.approve(true, history, now, {}, { true }, {}) { submitted++; true })
        assertEquals(InviteStatus.Sent, history.find(event)?.status)
        assertEquals(InviteAnswer.TENTATIVE, history.find(event)?.answer)
        val followUp = InviteConfirm(item, event, null, history.find(event), calendar.preview(item, false) {})
        assertEquals(InviteResult.Added, followUp.approve(true, history, now, {}, { true }, {}) { submitted++; true })
        assertEquals(2, calendarWrites)
        assertEquals(2, submitted)
    }

    @Test fun aLockAfterAcceptanceStopsTheNextOperationAndKeepsTheReceipt() {
        var active = true
        val prompt = InviteConfirm(item, event, InviteAnswer.ACCEPTED, null, calendar.preview(item, false) {})
        assertThrows(CancellationException::class.java) {
            prompt.approve(true, history, now, { if (!active) throw CancellationException() }, { true }, {}) {
                submitted++
                active = false
                true
            }
        }
        assertEquals(InviteStatus.Sent, history.find(event)?.status)
        assertEquals(0, calendarWrites)
        assertEquals(1, submitted)
    }

    @Test fun differentDestinationAndAChangedVersionCannotReuseAPreview() {
        val plan = calendar.preview(item, false) {}
        val other = Invitation.read(inviteFixture { it.replace("SEQUENCE:2", "SEQUENCE:3") }.toByteArray(),
            "REQUEST", "host@example.test", "guest@example.test")
        assertThrows(IllegalArgumentException::class.java) { InviteConfirm(MailEvent.of(other), other, null, null, plan) }
        assertThrows(IllegalArgumentException::class.java) { InviteConfirm(item, event, InviteAnswer.DECLINED, null, plan) }
        val prompt = InviteConfirm(item, event, null, null, plan)
        assertEquals(InviteResult.Changed, prompt.approve(true, history, now, {}, { true }, { throw DavConflict() }) { submitted++; true })
        assertEquals(0, submitted)
        assertEquals(0, calendarWrites)
    }
}
