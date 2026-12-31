package org.schwier.leoposta

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

internal class InboxSelection {
    var ids by mutableStateOf(emptySet<Long>())
        private set
    var prompt by mutableStateOf<InboxChange?>(null)
    var target by mutableStateOf<String?>(null)
    private var range by mutableStateOf<KeyRange?>(null)
    val cursor get() = range?.cursor

    fun replace(next: Set<Long>) {
        ids = next
        range = null
        prompt = null
        target = null
    }

    fun clear() = replace(emptySet())

    fun extend(rows: List<Letter>, current: Long?, delta: Int): Boolean {
        if (range == null && ids.size > 1) return false
        val next = extendSelection(rows, range, current ?: ids.singleOrNull(), delta)
        if (next == null) {
            clear()
            return false
        }
        range = next
        ids = next.ids
        return true
    }

    fun ask(change: InboxChange, work: InboxWork, account: Account, folder: String) {
        if (ids.isEmpty() || work.working || prompt != null) return
        target = null
        prompt = change
        if (change == InboxChange.Move) work.loadFolders(account, folder)
    }
}
