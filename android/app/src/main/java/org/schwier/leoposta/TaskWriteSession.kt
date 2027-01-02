package org.schwier.leoposta

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel

internal class TaskWriteSession : ViewModel() {
    private val reviews = mutableStateListOf<DavBinding>()
    var writing by mutableStateOf(false)
        private set

    fun pending(account: Account, login: DavLogin) = reviews.firstOrNull { it.matches(account, login) }

    fun confirm(review: DavBinding) {
        reviews.remove(review)
    }

    suspend fun submit(account: Account, login: DavLogin, action: suspend () -> TaskWriteResult): TaskWriteResult? {
        if (writing || pending(account, login) != null) return null
        val owner = DavBinding(account, DavKind.Task, login)
        writing = true
        try {
            val result = action()
            if (result.steps.failed > 0) reviews.add(owner)
            return result
        } catch (error: Exception) {
            if (error !is DavConflict && error !is IllegalArgumentException) reviews.add(owner)
            throw error
        } finally {
            writing = false
        }
    }
}
