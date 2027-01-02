package org.schwier.leoposta

import androidx.lifecycle.ViewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient

internal class DavClient(private val http: () -> OkHttpClient.Builder = { OkHttpClient.Builder() }) : ViewModel() {
    fun choices(login: DavLogin, previous: DavLogin?, kind: DavKind, checkActive: () -> Unit) =
        DavChoices(login, previous, kind, directory(login, kind, previous != null, checkActive))

    private fun directory(login: DavLogin, kind: DavKind, siblings: Boolean, checkActive: () -> Unit) =
        Dav.directory(login, kind, siblings, http, checkActive)

    fun createTaskList(login: DavLogin, directory: DavDirectory, home: String, title: String, checkActive: () -> Unit) =
        Dav.createTaskList(login, directory, home, title, http(), checkActive)

    fun select(
        context: android.content.Context, account: Account, options: DavChoices, action: DavAction, checkActive: () -> Unit
    ) = options.select(action, checkActive, {
        check(!OfflineDavStore.exists(context, account, options.kind))
        if (options.previous == null) check(account in Vault.accounts(context))
        Dav.load(context, account, options.kind)
    }, { creation ->
        createTaskList(options.login, options.directory, creation.home, creation.name, checkActive)
    }, { login ->
        if (action is DavAction.Create) {
            val result = directory(login, DavKind.Task, false, checkActive)
            check(result.collections.singleOrNull() == DavCollection(login.url, action.name.trim()))
        }
        checkActive()
        list(login, options.kind)
    }, { chosen ->
        Dav.replaceChoice(context, account, options.kind, options.previous, chosen, checkActive)
    })

    fun list(login: DavLogin, kind: DavKind = DavKind.Contact) = Dav.fetch(login, kind, http())

    suspend fun contactChoices(login: DavLogin) = withContext(Dispatchers.IO) {
        suspendCancellableCoroutine<List<RecipientChoice>> { read ->
            read.resumeWith(runCatching {
                val rows = Dav.fetch(login, DavKind.Contact, http()) { call ->
                    read.invokeOnCancellation { call.cancel() }
                }
                ensureActive()
                recipientChoices(rows.map { it.document })
            })
        }
    }

    fun save(login: DavLogin, original: DavResource?, fields: Map<String, String>, photo: ContactPhotoEdit) =
        Dav.put(login, DavKind.Contact, original, fields, photo, http())

    fun saveEntry(login: DavLogin, kind: DavKind, original: DavResource?, fields: Map<String, String>) =
        Dav.put(login, kind, original, fields, http = http())

    fun event(
        login: DavLogin, previous: DavResource?, original: java.time.LocalDate?, fields: Map<String, String>?,
        checkActive: () -> Unit
    ) {
        require(previous == null || previous.document.kind == DavKind.Event)
        checkActive()
        val client = http().addNetworkInterceptor { chain ->
            checkActive()
            chain.proceed(chain.request())
        }
        when {
            original != null -> Dav.modifyInstance(login, requireNotNull(previous), original, fields, client)
            fields == null -> Dav.delete(login, requireNotNull(previous), client)
            else -> Dav.put(login, DavKind.Event, previous, fields, http = client)
        }
    }

    fun delete(login: DavLogin, row: DavResource) = Dav.delete(login, row, http())

    fun task(login: DavLogin, list: TaskSteps, original: DavResource?, fields: Map<String, String>?,
             checkActive: () -> Unit): TaskWriteResult =
        writeTask(list, original, fields, checkActive) { row, update ->
            if (update == null) delete(login, requireNotNull(row))
            else Dav.putTask(login, row, update, http())
        }

    fun offline(
        login: DavLogin, book: OfflineDavBook, store: OfflineDavStore, previous: OfflineDavCopy?,
        checkActive: () -> Unit
    ): OfflineDavTransfer {
        var expected = previous
        return OfflineDavTransfer(book, checkActive, {
            store.checkCurrent(expected)
            list(login, book.kind)
        }, { row, fields ->
            store.checkCurrent(expected)
            saveEntry(login, book.kind, row, fields)
        }, { before, after ->
            store.save(before, after)
            expected = after
        })
    }

    fun invitations(login: DavLogin) = InviteCalendar.open(login, http)

    fun files(login: DavLogin, kind: DavKind) = DavFileRemote(login, kind) { request ->
        Dav.execute(login, request.newBuilder(), http())
    }
}
