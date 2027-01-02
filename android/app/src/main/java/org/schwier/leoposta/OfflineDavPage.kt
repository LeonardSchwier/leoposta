package org.schwier.leoposta

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.withContext

internal class OfflineDavWork : ViewModel() {
    private val active = mutableStateListOf<DavBinding>()

    inner class Owner(account: Account, kind: DavKind, login: DavLogin) {
        private val binding = DavBinding(account, kind, login)
        val uploading: Boolean get() = active.any(binding::sameCollection)
        var running by mutableStateOf(false)
            private set

        suspend fun submit(command: OfflineCommand, run: suspend () -> Unit) {
            if (running || (uploading && command != OfflineCommand.Open)) return
            running = true
            val send = command == OfflineCommand.Upload
            if (send) active.add(binding)
            try {
                run()
            } finally {
                if (send) active.remove(binding)
                running = false
            }
        }
    }
}

internal enum class OfflineCommand(val failure: String) {
    Open("Kopie konnte nicht geöffnet werden."),
    Download("Abruf fehlgeschlagen. Die letzte vollständige Kopie bleibt erhalten."),
    Edit("Änderung konnte nicht gespeichert werden. Eingaben und Speicherplatz prüfen."),
    Discard("Die Änderung konnte nicht verworfen werden."),
    Upload("Übertragung nicht bestätigt. Bitte zuerst die Serverdaten erneut abrufen."),
    Remove("Die Kopie konnte nicht entfernt werden."),
    Erase("Die beschädigte Kopie konnte nicht entfernt werden."),
    Password("Passwort konnte nicht bestätigt werden. Zugang und Verbindung prüfen.")
}

internal class OfflineSnapshot(
    val copy: OfflineDavCopy?,
    val listing: OfflineDavListing?,
    val bytes: Long,
    val damage: OfflineDavDamage? = null
) {
    override fun toString() = "OfflineSnapshot(redacted)"
}

internal class OfflineDavPage(
    private val context: Context,
    private val account: Account,
    private val access: DavAccess,
    private val client: DavClient,
    initial: DavLogin,
    kind: DavKind
) {
    val book = OfflineDavBook(initial.url, kind)
    private var login = initial
    var snapshot by mutableStateOf<OfflineSnapshot?>(null)
        private set
    var message by mutableStateOf("")
        private set

    private fun prepare(copy: OfflineDavCopy?) = OfflineSnapshot(copy,
        copy?.let { OfflineDavListing(book, it) }, OfflineDavStore.file(context, account, book.kind).length())

    suspend fun execute(
        command: OfflineCommand, path: String, title: String, notes: String, password: String
    ): Boolean {
        val session = currentCoroutineContext().job
        val checkActive = {
            session.ensureActive()
            access.checkActive()
        }
        checkActive()
        val previous = snapshot
        val copy = previous?.copy
        val store = OfflineDavStore(context, account, book.kind, login, checkActive)
        val transfer = client.offline(login, book, store, copy, checkActive)
        message = ""
        var confirmed = false
        var renewed: DavLogin? = null
        val result = withContext(Dispatchers.IO) {
            try {
                val next = when (command) {
                    OfflineCommand.Open -> store.load()
                    OfflineCommand.Download -> transfer.refresh(copy)
                    OfflineCommand.Edit -> book.edit(checkNotNull(copy), path, title, notes).also { store.save(copy, it) }
                    OfflineCommand.Discard -> book.discard(checkNotNull(copy), path).also { store.save(copy, it) }
                    OfflineCommand.Upload -> transfer.send(checkNotNull(copy), path)
                    OfflineCommand.Remove -> {
                        store.remove(checkNotNull(copy))
                        null
                    }
                    OfflineCommand.Erase -> {
                        store.removeDamaged(checkNotNull(previous?.damage))
                        null
                    }
                    OfflineCommand.Password -> {
                        require(password.isNotEmpty() && password.length <= 4096 && password.none(Char::isISOControl))
                        val proposed = login.copy(password = password)
                        store.checkCurrent(checkNotNull(copy))
                        client.list(proposed, book.kind)
                        store.checkCurrent(copy)
                        Dav.replaceChoice(context, account, book.kind, login, proposed, checkActive)
                        renewed = proposed
                        copy
                    }
                }
                checkActive()
                val saved = prepare(next)
                confirmed = true
                saved
            } catch (e: CancellationException) {
                throw e
            } catch (e: OfflineDavDamage) {
                OfflineSnapshot(null, null, 0, e)
            } catch (_: Exception) {
                checkActive()
                try {
                    prepare(store.load())
                } catch (e: CancellationException) {
                    throw e
                } catch (e: OfflineDavDamage) {
                    OfflineSnapshot(null, null, 0, e)
                } catch (_: Exception) {
                    null
                }
            }
        }
        checkActive()
        val updated = result?.copy
        val pending = updated?.changes?.singleOrNull { it.path == path }
        renewed?.let { login = it }
        snapshot = result
        message = when {
            !confirmed -> command.failure
            command == OfflineCommand.Upload && pending == null -> "Übertragung bestätigt."
            command == OfflineCommand.Upload && pending?.mark == OfflineMark.Ready ->
                "Änderung nicht übernommen. Bitte vor einem neuen Versuch den Stand prüfen."
            command == OfflineCommand.Password -> "DAV-Passwort aktualisiert."
            command == OfflineCommand.Edit && pending == null -> "Keine Änderung gegenüber dem Original."
            else -> ""
        }
        return confirmed
    }
}
