package org.schwier.leoposta

import android.content.Context
import android.util.AtomicFile
import okhttp3.Credentials
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSink
import java.net.URI
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.mail.internet.InternetAddress

internal data class DavLogin(val url: String, val user: String, val password: String) {
    override fun toString() = "DavLogin(redacted)"
}

internal data class DavItem(val title: String, val email: String, val date: String) {
    override fun toString() = "DavItem(redacted)"
}

internal object Dav {
    private const val LIMIT = 2 * 1024 * 1024
    private const val CARD = "urn:ietf:params:xml:ns:carddav"
    private const val CAL = "urn:ietf:params:xml:ns:caldav"

    internal fun endpoint(url: String): HttpUrl {
        val uri = URI.create(url)
        require(uri.scheme.equals("https", true) && uri.host != null && uri.rawUserInfo == null)
        require(uri.rawQuery == null && uri.rawFragment == null && uri.port != 0)
        return url.toHttpUrl()
    }

    private fun scope(a: Account, kind: DavKind): ByteArray =
        "leoposta.dav.v1/${when (kind) { DavKind.Contact -> "false"; DavKind.Event -> "true"; DavKind.Task -> "task" }}/${a.imapPort}/${a.imap}/${a.email}".toByteArray()

    private fun file(c: Context, a: Account, kind: DavKind): AtomicFile {
        val digest = MessageDigest.getInstance("SHA-256").digest(scope(a, kind))
        val id = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        return AtomicFile(c.noBackupFilesDir.resolve("dav-$id"))
    }

    fun remove(c: Context, a: Account, calendar: Boolean) {
        val kinds = if (calendar) listOf(DavKind.Event, DavKind.Task) else listOf(DavKind.Contact)
        synchronized(this) {
            for (kind in kinds) {
                OfflineDavStore.clear(c, a, kind)
                file(c, a, kind).delete()
            }
        }
        if (calendar) DavSubscriptions(c, a).clear()
    }

    @Synchronized fun remove(c: Context, a: Account, kind: DavKind) {
        check(!OfflineDavStore.exists(c, a, kind))
        file(c, a, kind).delete()
    }

    @Synchronized fun save(c: Context, a: Account, kind: DavKind, login: DavLogin) {
        store(c, a, kind, login) {}
    }

    @Synchronized fun replaceChoice(
        c: Context, a: Account, kind: DavKind, previous: DavLogin?, login: DavLogin, checkActive: () -> Unit
    ) {
        synchronized(Vault) {
            checkActive()
            check(load(c, a, kind) == previous)
            store(c, a, kind, login, verified = true, checkActive)
        }
    }

    private fun store(
        c: Context, a: Account, kind: DavKind, login: DavLogin, verified: Boolean = false, checkActive: () -> Unit
    ) {
        validate(login)
        if (OfflineDavStore.exists(c, a, kind)) {
            val previous = checkNotNull(load(c, a, kind))
            OfflineDavStore.checkBinding(previous, login, verified)
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, requireNotNull(Vault.keyFor(c, a)))
        cipher.updateAAD(scope(a, kind))
        val encrypted = cipher.doFinal(listOf(login.url, login.user, login.password).joinToString("\n").toByteArray())
        val f = file(c, a, kind)
        checkActive()
        val output = f.startWrite()
        try {
            output.write(cipher.iv)
            output.write(encrypted)
            checkActive()
            f.finishWrite(output)
        } catch (e: Exception) {
            f.failWrite(output)
            throw e
        }
    }

    @Synchronized fun load(c: Context, a: Account, kind: DavKind): DavLogin? {
        val bytes = try {
            file(c, a, kind).openRead().use {
                require(it.channel.size() in 28L..65536L)
                it.readBytes()
            }
        } catch (_: java.io.FileNotFoundException) {
            return null
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, requireNotNull(Vault.keyFor(c, a)), GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(scope(a, kind))
        val fields = cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString().split('\n')
        return DavLogin(fields[0], fields[1], fields[2])
    }

    fun child(base: String, href: String): HttpUrl {
        val root = endpoint(base)
        require(root.encodedPath.endsWith('/') && !href.startsWith("//"))
        val uri = URI.create(href)
        require(uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null)
        require(uri.rawPath != null && uri.rawPath.split('/').none { it == "." || it == ".." })
        require(!Regex("%(2f|5c|25|2e|00|0d|0a)", RegexOption.IGNORE_CASE).containsMatchIn(uri.rawPath))
        val target = endpoint(URI.create(base).resolve(uri).toASCIIString())
        require(target.host == root.host && target.port == root.port)
        require(target.pathSegments.dropLast(1) == root.pathSegments.dropLast(1))
        require(target.pathSegments.last().isNotBlank() && target.pathSegments.last().none { it.isISOControl() })
        return target
    }

    fun strong(etag: String): String {
        require(etag.matches(Regex("\"[!#-~]{1,512}\"")))
        return etag
    }

    internal fun Request.singleWrite(): Request {
        if (method != "PUT" && method != "DELETE" && method != "MKCALENDAR") return this
        if (body?.isOneShot() == true) return this
        val source = body
        val once = object : RequestBody() {
            override fun isOneShot() = true
            override fun contentType() = source?.contentType()
            override fun contentLength() = source?.contentLength() ?: 0L
            override fun writeTo(sink: BufferedSink) {
                source?.writeTo(sink)
            }
        }
        return newBuilder().method(method, once).build()
    }

    internal fun execute(login: DavLogin, request: Request.Builder,
                         http: OkHttpClient.Builder = OkHttpClient.Builder()): String {
        request.header("Authorization", Credentials.basic(login.user, login.password, Charsets.UTF_8))
        val client = http.followRedirects(false).followSslRedirects(false)
            .retryOnConnectionFailure(false).callTimeout(35, TimeUnit.SECONDS).build()
        try {
            return client.newCall(request.build().singleWrite()).execute().use { response ->
                if (response.code == 412) throw DavConflict()
                if (response.code == 403 && response.request.method == "PROPFIND") throw DavListingDenied()
                if (response.request.method == "MKCALENDAR") {
                    check(response.code == 201)
                    return@use ""
                }
                if (response.request.method !in setOf("REPORT", "PROPFIND")) {
                    check(response.code in listOf(200, 201, 204))
                    return@use ""
                }
                check(response.code == 207)
                val source = requireNotNull(response.body).source()
                require(!source.request(LIMIT + 1L))
                source.readByteArray().decodeToString(throwOnInvalidSequence = true)
            }
        } finally {
            client.connectionPool.evictAll()
        }
    }

    private fun validate(login: DavLogin) {
        endpoint(login.url)
        require(login.user.isNotBlank() && ':' !in login.user && login.password.isNotEmpty())
        require(listOf(login.url, login.user, login.password).all { it.length <= 4096 && it.none(Char::isISOControl) })
    }

    fun discover(login: DavLogin, kind: DavKind): List<DavCollection> =
        directory(login, kind, false).collections

    @JvmOverloads fun directory(
        login: DavLogin, kind: DavKind, siblings: Boolean,
        http: () -> OkHttpClient.Builder = { OkHttpClient.Builder() }, checkActive: () -> Unit = {}
    ): DavDirectory {
        validate(login)
        return DavDiscovery.directory(login.url, kind, siblings) { url, depth, body ->
            val request = Request.Builder().url(url).header("Depth", depth.toString())
                .method("PROPFIND", body.toRequestBody("application/xml; charset=utf-8".toMediaType()))
            checkActive()
            execute(login, request, http())
        }
    }

    @JvmOverloads fun createTaskList(
        login: DavLogin, directory: DavDirectory, home: String, title: String,
        http: OkHttpClient.Builder = OkHttpClient.Builder(), checkActive: () -> Unit = {}
    ): DavLogin {
        validate(login)
        val request = taskListRequest(login, directory, home, title, java.util.UUID.randomUUID())
        checkActive()
        execute(login, request.newBuilder(), http)
        return login.copy(url = request.url.toString())
    }

    @JvmOverloads fun fetch(
        login: DavLogin, kind: DavKind, http: OkHttpClient.Builder = OkHttpClient.Builder()
    ): List<DavResource> {
        val report = if (kind != DavKind.Contact) {
            """<c:calendar-query xmlns:d="DAV:" xmlns:c="$CAL">
              <d:prop><d:getetag/><c:calendar-data/></d:prop>
              <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="${kind.component}"/></c:comp-filter></c:filter>
            </c:calendar-query>"""
        } else {
            """<c:addressbook-query xmlns:d="DAV:" xmlns:c="$CARD">
              <d:prop><d:getetag/><c:address-data/></d:prop><c:filter/>
            </c:addressbook-query>"""
        }
        val request = Request.Builder().url(endpoint(login.url)).header("Depth", "1")
            .method("REPORT", report.toRequestBody("application/xml; charset=utf-8".toMediaType()))
        return resources(execute(login, request, http), kind, DavDiscovery.forCollection(login).url)
    }

    @JvmOverloads fun put(
        login: DavLogin, kind: DavKind, old: DavResource?, fields: Map<String, String>,
        photo: ContactPhotoEdit = ContactPhotoEdit.Keep, http: OkHttpClient.Builder = OkHttpClient.Builder()
    ) {
        require(kind == DavKind.Contact || photo == ContactPhotoEdit.Keep)
        require(old == null || old.document.kind == kind)
        val body = when {
            kind == DavKind.Contact -> renderContact(old?.document, fields, photo)
            kind == DavKind.Task -> renderTask(old?.document, fields).wire
            old == null -> newDav(kind, fields)
            old.document.writable -> old.document.render(fields)
            else -> old.document.renderSeries(fields)
        }
        upload(login, kind, old, body, http)
    }

    fun putTask(login: DavLogin, original: DavResource?, update: TaskUpdate, http: OkHttpClient.Builder) {
        require(original == null || original.document.kind == DavKind.Task && original.document.writable)
        val doc = DavDocument(update.wire, DavKind.Task)
        require(doc.writable && (original == null || doc.field("UID") == original.document.field("UID")))
        upload(login, DavKind.Task, original, update.wire, http)
    }

    private fun upload(login: DavLogin, kind: DavKind, old: DavResource?, body: String, http: OkHttpClient.Builder) {
        val suffix = if (kind == DavKind.Contact) ".vcf" else ".ics"
        val type = if (kind == DavKind.Contact) "text/vcard" else "text/calendar"
        val href = old?.href ?: java.util.UUID.randomUUID().toString() + suffix
        val request = Request.Builder().url(child(login.url, href))
        if (old == null) request.header("If-None-Match", "*")
        else request.header("If-Match", strong(old.etag))
        val data = body.toRequestBody("$type; charset=utf-8".toMediaType())
        require(data.contentLength() <= LIMIT)
        execute(login, request.put(data), http)
    }

    private fun replace(login: DavLogin, row: DavResource, body: String, type: String) {
        val request = Request.Builder().url(child(login.url, row.href)).header("If-Match", strong(row.etag))
        val data = body.toRequestBody("$type; charset=utf-8".toMediaType())
        require(data.contentLength() <= LIMIT)
        execute(login, request.put(data))
    }

    @JvmOverloads fun modifyInstance(
        login: DavLogin, row: DavResource, original: java.time.LocalDate, changes: Map<String, String>?,
        http: OkHttpClient.Builder = OkHttpClient.Builder()
    ) {
        require(row.document.kind == DavKind.Event)
        val body = row.document.changeOccurrence(original, changes)
        upload(login, DavKind.Event, row, body, http)
    }

    fun merge(login: DavLogin, target: DavResource, source: DavResource) {
        val keep = child(login.url, target.href)
        val drop = child(login.url, source.href)
        require(keep != drop)
        val merged = target.document.mergedCard(source.document)
        val fresh = fetch(login, DavKind.Contact)
        fun checkCurrent(resource: DavResource, url: HttpUrl) {
            val current = fresh.singleOrNull { child(login.url, it.href) == url }
            if (current == null || strong(resource.etag) != current.etag) throw DavConflict()
        }
        checkCurrent(target, keep)
        checkCurrent(source, drop)
        replace(login, target, merged, "text/vcard")
        val verified = fetch(login, DavKind.Contact).single { child(login.url, it.href) == keep }
        val expected = DavDocument(merged, DavKind.Contact)
        require(verified.document.field("UID") == expected.field("UID"))
        for (name in DavKind.Contact.fields.keys) {
            require(verified.document.values(name).containsAll(expected.values(name)))
        }
        delete(login, source)
    }

    @JvmOverloads fun delete(login: DavLogin, row: DavResource, http: OkHttpClient.Builder = OkHttpClient.Builder()) {
        require(row.document.writable || row.document.kind == DavKind.Event && row.document.canEditOccurrence())
        val request = Request.Builder().url(child(login.url, row.href)).header("If-Match", strong(row.etag))
        execute(login, request.delete(), http)
    }

    internal fun parse(xml: String, calendar: Boolean): List<DavItem> =
        resources(xml, if (calendar) DavKind.Event else DavKind.Contact).map {
            val doc = it.document
            DavItem(doc.field(if (calendar) "SUMMARY" else "FN"), doc.field("EMAIL"),
                doc.field("DTSTART").replace("-", "").replace(" ", "T"))
        }

    private fun resources(xml: String, kind: DavKind, collection: String? = null): List<DavResource> {
        val namespace = if (kind == DavKind.Contact) CARD else CAL
        val tag = if (kind == DavKind.Contact) "address-data" else "calendar-data"
        val seen = mutableSetOf<HttpUrl>()
        return DavDiscovery.report(xml).mapNotNull { response ->
            val properties = response.successfulProperties()
            val documents = properties.filter { it.matches(namespace, tag) }
            if (collection == null && documents.isEmpty()) return@mapNotNull null
            val data = requireNotNull(documents.singleOrNull())
            require(data.children.isEmpty() && data.text.isNotBlank())
            val href = response.one("DAV:", "href")?.also { require(it.children.isEmpty()) }?.value().orEmpty()
            if (collection != null) require(seen.add(child(collection, href)))
            val tags = properties.filter { it.matches("DAV:", "getetag") }
            require(tags.size <= 1 && tags.all { it.children.isEmpty() })
            DavResource(href, tags.singleOrNull()?.value().orEmpty(), DavDocument(data.text.toString(), kind))
        }
    }
}

internal class DavConflict : Exception()
internal class DavListingDenied : IllegalStateException()
internal class DavResource(val href: String, val etag: String, val document: DavDocument)
