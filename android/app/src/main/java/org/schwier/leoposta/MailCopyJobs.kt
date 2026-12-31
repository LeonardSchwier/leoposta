package org.schwier.leoposta

import androidx.compose.runtime.*
import java.time.Instant
import java.time.ZoneOffset
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first

internal enum class CopyAction { Download, Remove, ReviewDamage, Discard }

internal class MailCopyJobs(
    private val cache: Offline,
    private val account: Account,
    private val access: DavAccess,
    private val scope: CoroutineScope
) {
    var saved by mutableStateOf<MailCopyIndex?>(null)
        private set
    var choice by mutableStateOf<MailCopyChoice?>(null)
    var damage by mutableStateOf<MailCopyDamage?>(null)
        private set
    var loading by mutableStateOf(true)
        private set
    var waiting by mutableStateOf(false)
        private set
    var cleanupPending by mutableStateOf(false)
        private set
    var notice by mutableStateOf("")
        private set
    var paused by mutableStateOf(false)
        private set
    var stopping by mutableStateOf(false)
        private set
    var copying by mutableStateOf(false)
        private set
    var progress by mutableStateOf<MailCopyProgress?>(null)
        private set
    var prompt by mutableStateOf<CopyAction?>(null)
    private var job: Job? = null
    private var closed = false

    private suspend fun refresh(folders: List<String>, action: CopyAction?, note: String) {
        loading = true
        val before = saved?.generation
        try {
            while (true) {
                val status = withContext(Dispatchers.IO) {
                    val task = currentCoroutineContext()
                    cache.copies(account) { task.ensureActive(); access.checkActive() }.review()
                }
                access.checkActive()
                saved = status.index
                choice = MailCopyChoice(folders, saved)
                damage = null
                cleanupPending = !status.cleaned
                val completion = status.waiting ?: break
                waiting = true
                loading = false
                notice = "Vorherige Übertragung wird beendet …"
                completion.await()
            }
            val next = saved
            notice = when {
                action == CopyAction.Download && next != null && before != next.generation -> "Kopie gespeichert."
                action in setOf(CopyAction.Remove, CopyAction.Discard) && next == null -> "Kopie vom Gerät entfernt."
                else -> note
            }
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            saved = null
            choice = null
            damage = e as? MailCopyDamage
            notice = if (damage != null) "Die Offline-Kopie ist nicht lesbar." else
                "Zugriff gerade nicht möglich. Bitte erneut versuchen."
        } finally {
            waiting = false
            loading = false
        }
    }

    fun reload(folders: List<String>) {
        if (closed || job?.isActive == true || !scope.isActive) return
        loading = true
        job = scope.launch { refresh(folders, null, "") }
    }

    private suspend fun download(store: MailCopyStore, selected: MailCopyScope, check: () -> Unit) {
        val started = Instant.now()
        val since = selected.since(started.atZone(ZoneOffset.UTC).toLocalDate())
        suspend fun checkpoint() {
            check()
            if (paused) snapshotFlow { paused }.first { !it }
            check()
        }
        store.replace(saved?.generation, selected, started.toEpochMilli()) { sink ->
            val transfer = MailCopyTransfer(sink, ::checkpoint) { progress = it }
            val result = selected.folders.map { name ->
                checkpoint()
                MailCopyImap.open(account, name).use { transfer.copy(name, since, it) }
            }
            checkpoint()
            result
        }
    }

    fun confirm(folders: List<String>) {
        val action = prompt ?: return
        if (closed || loading || waiting || copying || job?.isActive == true || !scope.isActive) return
        if (action == CopyAction.ReviewDamage) {
            prompt = CopyAction.Discard
            return
        }
        val selected = choice?.selection
        val old = saved
        val failure = damage
        prompt = null
        copying = action == CopyAction.Download
        loading = !copying
        stopping = false
        paused = false
        notice = ""
        progress = null
        val task = scope.launch(start = CoroutineStart.LAZY) {
            var note = ""
            try {
                withContext(Dispatchers.IO) {
                    val current = currentCoroutineContext()
                    val check: () -> Unit = { current.ensureActive(); access.checkActive() }
                    val store = cache.copies(account, check)
                    check()
                    when (action) {
                        CopyAction.Download -> download(store, checkNotNull(selected), check)
                        CopyAction.Remove -> store.remove(checkNotNull(old).generation)
                        CopyAction.Discard -> store.discard(checkNotNull(failure))
                        CopyAction.ReviewDamage -> error("Confirmation missing")
                    }
                }
            } catch (e: CancellationException) {
                note = "Kopie gestoppt."
                throw e
            } catch (_: MailCopySpace) {
                note = "Kopie nicht geändert. Mindestens 256 MiB müssen frei bleiben."
            } catch (_: Exception) {
                note = if (action == CopyAction.Download)
                    "Kopie nicht geändert. Ordner, Verbindung und Speicher prüfen."
                else "Kopie nicht entfernt. Bitte aktuellen Stand prüfen."
            } finally {
                copying = false
                loading = true
                stopping = false
                paused = false
                progress = null
                if (!closed && scope.isActive) {
                    job = scope.launch { refresh(folders, action, note) }
                }
            }
        }
        job = task
        task.start()
    }

    fun pause() {
        if (copying && !stopping) paused = !paused
    }

    fun stop() {
        if (copying) {
            stopping = true
            job?.cancel()
        }
    }

    fun close() {
        closed = true
        job?.cancel()
    }
}
