package org.schwier.leoposta

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel

internal sealed interface DavAction {
    class Open(val collection: DavCollection) : DavAction
    class Create(val home: String, val name: String) : DavAction
}

internal class DavSelection(val login: DavLogin, kind: DavKind, loaded: List<DavResource>) {
    val steps = if (kind == DavKind.Task) TaskSteps(loaded) else null
    val rows = steps?.ordered() ?: loaded
}

internal class DavChoices(
    val login: DavLogin, val previous: DavLogin?, val kind: DavKind, val directory: DavDirectory
) {
    init { require(previous == null || previous == login) }

    fun select(
        action: DavAction, checkActive: () -> Unit, current: () -> DavLogin?,
        create: (DavAction.Create) -> DavLogin, read: (DavLogin) -> List<DavResource>,
        save: (DavLogin) -> Unit
    ): DavSelection {
        fun checkCurrent() {
            checkActive()
            check(current() == previous)
            checkActive()
        }
        checkCurrent()
        val target = when (action) {
            is DavAction.Open -> {
                require(action.collection in directory.collections)
                val url = DavDiscovery.checkedLocation(login, action.collection.url)
                login.copy(url = url.toString())
            }
            is DavAction.Create -> {
                require(kind == DavKind.Task && validTaskName(directory, action.home, action.name))
                DavDiscovery.checkedLocation(login, action.home)
                val made = create(action)
                require(made == login.copy(url = made.url))
                val url = DavDiscovery.checkedLocation(login, made.url)
                require(url.toString().removeSuffix("/").substringBeforeLast('/') + "/" == action.home)
                require(made.url != login.url && directory.calendars.none { it.url == made.url })
                checkCurrent()
                made
            }
        }
        checkActive()
        val rows = read(target)
        require(action !is DavAction.Create || rows.isEmpty())
        val result = DavSelection(target, kind, rows)
        checkCurrent()
        save(target)
        return result
    }
}

internal class DavSelectionSession : ViewModel() {
    private val reviews = mutableStateListOf<DavBinding>()
    var busy by mutableStateOf(false)
        private set

    fun pending(account: Account, login: DavLogin, home: String) =
        reviews.firstOrNull { it.matches(account, login.copy(url = home)) }

    fun confirm(review: DavBinding) {
        reviews.remove(review)
    }

    suspend fun <T : Any> submit(account: Account, login: DavLogin, action: DavAction, run: suspend () -> T): T? {
        if (busy) return null
        val owner = if (action is DavAction.Create) {
            if (pending(account, login, action.home) != null) return null
            DavBinding(account, DavKind.Task, login.copy(url = action.home))
        } else null
        busy = true
        try {
            return run()
        } catch (error: Exception) {
            if (owner != null) reviews.add(owner)
            throw error
        } finally {
            busy = false
        }
    }
}
