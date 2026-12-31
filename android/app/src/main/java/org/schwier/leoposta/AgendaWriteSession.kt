package org.schwier.leoposta

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import java.time.ZoneId
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive

internal fun DavResource.editableIn(login: DavLogin): Boolean {
    if (document.kind != DavKind.Event) return false
    return runCatching {
        require(document.writable || document.canEditOccurrence())
        Dav.strong(etag)
        Dav.child(login.url, href)
    }.isSuccess
}

internal class AgendaChange private constructor(
    val item: AgendaItem, val resize: Boolean, val fields: Map<String, String>,
    private val days: Int, private val minutes: Int, private val zone: ZoneId
) {
    companion object {
        fun prepare(item: AgendaItem, days: Int, minutes: Int, resize: Boolean, zone: ZoneId): AgendaChange? {
            val fields = AgendaShift.changes(item, days, minutes, resize, zone) ?: return null
            return AgendaChange(item, resize, fields, days, minutes, zone)
        }
    }

    fun current(login: DavLogin, rows: List<DavResource>, device: ZoneId): Boolean =
        zone == device && rows.any { it === item.row } && item.row.editableIn(login) &&
            AgendaShift.changes(item, days, minutes, resize, zone) == fields
}

internal class AgendaWriteSession : ViewModel() {
    var writing by mutableStateOf(false)
        private set
    private val reviews = mutableStateListOf<DavBinding>()

    fun pending(account: Account, login: DavLogin) = reviews.firstOrNull { it.matches(account, login) }

    fun confirm(review: DavBinding) {
        reviews.remove(review)
    }

    suspend fun submit(account: Account, login: DavLogin, grant: DavAccess, action: suspend () -> Unit): Boolean {
        currentCoroutineContext().ensureActive()
        grant.checkActive()
        if (writing || pending(account, login) != null) return false
        val owner = DavBinding(account, DavKind.Event, login)
        writing = true
        try {
            action()
            currentCoroutineContext().ensureActive()
            grant.checkActive()
            return true
        } catch (error: Exception) {
            if (error !is DavConflict && error !is IllegalArgumentException) reviews.add(owner)
            throw error
        } finally {
            writing = false
        }
    }
}
