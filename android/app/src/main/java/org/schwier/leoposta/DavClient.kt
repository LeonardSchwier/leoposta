package org.schwier.leoposta

import androidx.lifecycle.ViewModel
import okhttp3.OkHttpClient

internal class DavClient(private val http: () -> OkHttpClient.Builder = { OkHttpClient.Builder() }) : ViewModel() {
    fun list(login: DavLogin, kind: DavKind = DavKind.Contact) = Dav.fetch(login, kind, http())

    fun save(login: DavLogin, original: DavResource?, fields: Map<String, String>, photo: ContactPhotoEdit) =
        Dav.put(login, DavKind.Contact, original, fields, photo, http())

    fun files(login: DavLogin, kind: DavKind) = DavFileRemote(login, kind) { request ->
        Dav.execute(login, request.newBuilder(), http())
    }
}
