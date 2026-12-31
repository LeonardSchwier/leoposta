package org.schwier.leoposta

import androidx.lifecycle.ViewModel
import okhttp3.OkHttpClient

internal class DavClient(private val http: () -> OkHttpClient.Builder = { OkHttpClient.Builder() }) : ViewModel() {
    fun list(login: DavLogin, kind: DavKind = DavKind.Contact) = Dav.fetch(login, kind, http())

    fun save(login: DavLogin, original: DavResource?, fields: Map<String, String>, photo: ContactPhotoEdit) =
        Dav.put(login, DavKind.Contact, original, fields, photo, http())

    fun saveEntry(login: DavLogin, kind: DavKind, original: DavResource?, fields: Map<String, String>) =
        Dav.put(login, kind, original, fields, http = http())

    fun delete(login: DavLogin, row: DavResource) = Dav.delete(login, row, http())

    fun task(login: DavLogin, list: TaskSteps, original: DavResource?, fields: Map<String, String>?,
             checkActive: () -> Unit): TaskWriteResult =
        writeTask(list, original, fields, checkActive) { row, update ->
            if (update == null) delete(login, requireNotNull(row))
            else Dav.putTask(login, row, update, http())
        }

    fun files(login: DavLogin, kind: DavKind) = DavFileRemote(login, kind) { request ->
        Dav.execute(login, request.newBuilder(), http())
    }
}
