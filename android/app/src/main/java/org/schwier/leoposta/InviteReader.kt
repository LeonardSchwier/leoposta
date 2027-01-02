package org.schwier.leoposta

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext
import java.time.Instant

internal class InviteWork : ViewModel() {
    var running by mutableStateOf(false)
        private set

    suspend fun run(block: suspend () -> Unit) {
        if (running) return
        running = true
        try {
            block()
        } finally {
            running = false
        }
    }
}

internal class InvitePanel(
    val login: DavLogin?, val receipt: InviteReceipt?, val historyFailed: Boolean, val calendarFailed: Boolean
)

internal class InvitePreview(val request: InviteConfirm?, val status: String, val destination: DavLogin?)

internal class InviteReader(
    private val context: Context, private val account: Account, private val event: Invitation?,
    private val origin: MailOrigin, private val access: DavAccess, private val client: DavClient
) {
    private val history = DraftStore(context).replies(account)

    private suspend fun guard(): () -> Unit {
        val job = currentCoroutineContext().job
        return {
            job.ensureActive()
            access.checkActive()
            if (Vault.keyFor(context, account) == null) throw CancellationException()
            access.checkActive()
            job.ensureActive()
        }
    }

    private fun selected(login: DavLogin) {
        if (Dav.load(context, account, DavKind.Event) != login) throw DavConflict()
    }

    suspend fun load(): InvitePanel = withContext(Dispatchers.IO) {
        val check = guard()
        check()
        val receipt = runCatching { event?.takeIf { it.canRespond }?.let(history::find) }
        val calendar = runCatching { Dav.load(context, account, DavKind.Event) }
        check()
        InvitePanel(calendar.getOrNull(), receipt.getOrNull(), receipt.isFailure, calendar.isFailure)
    }

    suspend fun preview(
        current: InvitePanel, item: MailEvent, answer: InviteAnswer?, remove: Boolean
    ): InvitePreview = withContext(Dispatchers.IO) {
        val check = guard()
        check()
        require(item.account == account.email)
        if (answer != null) {
            val request = requireNotNull(event)
            check(!current.historyFailed && request.canRespond && history.find(request) == current.receipt)
            check(current.receipt?.allows(request, answer) != false)
        }
        val login = current.login
        var issue = ""
        val plan = if (login == null) null else try {
            client.invitations(login).preview(item, remove) { check(); selected(login); check() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            issue = "Kalender konnte nicht geprüft werden."
            null
        }
        check()
        val question = if (answer != null || plan?.change?.writes == true)
            InviteConfirm(item, event, answer, current.receipt, plan) else null
        val status = when {
            issue.isNotEmpty() -> issue
            plan == null -> "Keine Kalenderänderung."
            !plan.change.writes -> plan.change.label
            else -> ""
        }
        InvitePreview(question, status, login)
    }

    suspend fun approve(prompt: InvitePreview, change: Boolean): InviteResult = withContext(Dispatchers.IO) {
        val request = requireNotNull(prompt.request)
        val check = guard()
        request.approve(change, history, Instant.now(), check, { origin.confirm(account) }, {
            val login = requireNotNull(prompt.destination)
            selected(login)
            val old = request.plan?.original
            if (old != null && OfflineDavStore.exists(context, account, DavKind.Event)) {
                val store = OfflineDavStore(context, account, DavKind.Event, login, check)
                val target = Dav.child(login.url, old.href)
                if (store.load()?.changes?.any { Dav.child(login.url, it.path) == target } == true) throw DavConflict()
            }
        }) { outgoing -> Mail.sendInvitation(account, outgoing, check) }
    }

    suspend fun review(receipt: InviteReceipt, delivered: Boolean) = withContext(Dispatchers.IO) {
        guard()()
        history.review(requireNotNull(event), receipt, delivered)
    }
}
