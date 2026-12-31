package org.schwier.leoposta

internal class MonitorStart<T : Any> {
    @Volatile private var pending: T? = null

    fun request(prepare: () -> T, dispatch: () -> Unit) {
        if (pending != null) return
        val ready = prepare()
        synchronized(this) { pending = ready }
        try {
            dispatch()
        } catch (failure: Exception) {
            pending = null
            throw failure
        }
    }

    fun promote(restore: () -> T, publish: (T) -> Unit): T {
        val status = pending ?: restore()
        pending = null
        publish(status)
        return status
    }

    fun current(id: Int, latest: Int) = id == latest && pending == null

    fun permitted(id: Int, latest: () -> Int, enabled: () -> Boolean, allowed: () -> Boolean) =
        current(id, latest()) && enabled() && allowed() && current(id, latest())

    @Synchronized fun commit(id: Int, latest: () -> Int, write: () -> Unit): Boolean {
        if (!current(id, latest())) return false
        write()
        return true
    }

    fun stopActive(stop: () -> Unit) {
        if (pending == null) stop()
    }
}

internal class MonitorSelection(val folders: Set<String>, internal val token: Any)

internal class MonitorSelections {
    private val tokens = mutableMapOf<String, Any>()

    fun read(owner: String, folders: Set<String>) = MonitorSelection(folders, tokens.getOrPut(owner) { Any() })

    fun current(owner: String, selected: MonitorSelection) = tokens[owner] === selected.token

    fun invalidate(owner: String) {
        tokens.remove(owner)
    }
}

internal class MonitorJobs<T : Any>(private val jobId: (T) -> Int) {
    @Volatile private var current: T? = null

    @Synchronized fun begin(task: T) { current = task }

    fun active(task: T) = current === task

    @Synchronized fun commit(task: T, write: () -> Unit): Boolean {
        if (!active(task)) return false
        write()
        return true
    }

    fun end(task: T) = commit(task) { current = null }

    @Synchronized fun stop(signal: T): Boolean {
        val active = current ?: return false
        if (jobId(active) != jobId(signal)) return false
        current = null
        return true
    }

    @Synchronized fun clear() { current = null }
}
