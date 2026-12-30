package org.schwier.leoposta

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

internal class AlertLaunch : ViewModel() {
    var ticket by mutableStateOf<String?>(null)
        private set

    fun capture(action: String?, identifier: String?) {
        ticket = identifier?.takeIf { action == ACTION && AlertRecord.valid(it) }
    }

    fun finish(completed: String): Boolean {
        if (completed != ticket) return false
        cancel()
        return true
    }

    fun cancel() {
        ticket = null
    }

    fun cancelAndDismiss(dismiss: (String) -> Unit) {
        val cancelled = ticket ?: return
        cancel()
        viewModelScope.launch(Dispatchers.IO) {
            runCatching { dismiss(cancelled) }
        }
    }

    companion object {
        const val ACTION = "org.schwier.leoposta.OPEN_MAIL_FOLDER"
    }
}

internal fun canNavigateAlert(
    page: Page, mailbox: Boolean, busy: Boolean, sending: Boolean, moving: Boolean, restoring: Boolean,
    undo: Boolean, inboxAction: Boolean,
): Boolean = (page == Page.Inbox || page == Page.Folders) &&
    mailbox && !busy && !sending && !moving && !restoring && !undo && !inboxAction

internal fun eligibleAlert(
    key: String, accounts: List<Account>, enabled: Boolean, allowed: Boolean,
    paused: (Account) -> Boolean, folders: (Account) -> Set<String>,
): AlertTarget? {
    if (!enabled || !allowed) return null
    return selectedAlert(key, accounts) { a -> if (paused(a)) emptySet() else folders(a) }
}
