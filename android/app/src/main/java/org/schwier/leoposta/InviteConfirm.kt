package org.schwier.leoposta

import java.time.Instant
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean

internal enum class InviteResult(val description: String) {
    Unavailable("Original nicht bestätigt. Bitte Mail online neu öffnen."),
    Added("Termin eingetragen."), Updated("Termin aktualisiert."), Removed("Termin entfernt."),
    Changed("Kalender oder Termin geändert. Bitte erneut prüfen."),
    Check("Kalenderänderung unklar. Vor einem weiteren Versuch bitte den Kalender prüfen."), NotRequested("")
}

internal class InviteConfirm(
    val item: MailEvent, val event: Invitation?, val answer: InviteAnswer?,
    val expected: InviteReceipt?, val plan: MailCalendarPlan?
) {
    private val acted = AtomicBoolean()

    init {
        require(plan == null || plan.item === item)
        require(answer != null || plan?.change?.writes == true)
        if (event != null) require(item.represents(event))
        if (answer != null) {
            require(event?.canRespond == true)
            if (plan?.change?.writes == true)
                require((plan.change == MailChange.Remove) == (answer == InviteAnswer.DECLINED))
        }
    }

    fun approve(
        calendar: Boolean, history: InviteHistory, now: Instant, checkActive: () -> Unit,
        checkMail: () -> Boolean, checkCalendar: () -> Unit, send: (InviteReply) -> Boolean
    ): InviteResult {
        require(if (calendar) plan?.change?.writes == true else answer != null)
        check(acted.compareAndSet(false, true))
        checkActive()
        val available = checkMail()
        checkActive()
        if (!available) return InviteResult.Unavailable
        if (answer != null) history.send(requireNotNull(event), answer, expected, now, checkActive, send)
        if (!calendar) return InviteResult.NotRequested
        val target = requireNotNull(plan)
        return try {
            target.owner.commit(target, now) {
                checkActive()
                checkCalendar()
                checkActive()
            }
            when (target.change) {
                MailChange.Add -> InviteResult.Added
                MailChange.Remove -> InviteResult.Removed
                MailChange.Update -> InviteResult.Updated
                else -> error("Unconfirmed calendar action")
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: DavConflict) {
            InviteResult.Changed
        } catch (_: Exception) {
            InviteResult.Check
        }
    }
}
