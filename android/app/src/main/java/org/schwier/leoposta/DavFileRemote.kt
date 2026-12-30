package org.schwier.leoposta

import java.security.MessageDigest
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

internal class DavFilePlan(
    val owner: DavFileRemote,
    val entries: List<DavFileRecord>,
    val skipped: Int,
    val rejected: Int,
    val reasons: List<String>
) {
    val count get() = entries.size
    val confirmed = AtomicBoolean()
    val progress = DavFileProgress(skipped, rejected)
}

internal class DavFileProgress(skipped: Int, private val rejected: Int) {
    val imported = AtomicInteger()
    val skipped = AtomicInteger(skipped)

    fun result(uncertain: Boolean) = DavFileResult(imported.get(), skipped.get(), rejected, uncertain)
}

internal class DavFileResult(val imported: Int, val skipped: Int, val rejected: Int, val uncertain: Boolean) {
    fun counts() = "$imported importiert · $skipped übersprungen · $rejected abgelehnt"
}

internal class EmptyDavCollection : IllegalArgumentException()

internal class DavFileRemote @JvmOverloads constructor(
    private val login: DavLogin,
    private val kind: DavKind,
    private val send: (Request) -> String = { Dav.execute(login, it.newBuilder()) }
) {
    private val url = Dav.endpoint(login.url)
    private val cards = kind == DavKind.Contact
    private val metadata = "DAV:"
    private val format = if (cards) "urn:ietf:params:xml:ns:carddav" else "urn:ietf:params:xml:ns:caldav"
    private val data = if (cards) "address-data" else "calendar-data"
    private val success = Regex("""HTTP/\d+(?:\.\d+)?\s+200(?:\s+.*)?""", RegexOption.IGNORE_CASE)

    init {
        require((cards || kind == DavKind.Event) && url.encodedPath.endsWith('/'))
    }

    private fun query(method: String, xml: String): List<DavDiscovery.Element> {
        val request = Request.Builder().url(url).header("Depth", "1")
            .method(method, xml.toRequestBody("application/xml; charset=utf-8".toMediaType())).build()
        return DavDiscovery.responses(send(request), documents = true)
    }

    private fun properties(response: DavDiscovery.Element): List<DavDiscovery.Element> {
        response.one(metadata, "status")?.let { require(success.matches(it.value())) }
        return response.named(metadata, "propstat").filter {
            success.matches(it.one(metadata, "status")?.value().orEmpty())
        }.flatMap { requireNotNull(it.one(metadata, "prop")).children }.also { require(it.isNotEmpty()) }
    }

    private fun href(row: DavDiscovery.Element): String {
        val node = requireNotNull(row.one(metadata, "href"))
        require(node.children.isEmpty() && node.value().isNotBlank())
        return node.value()
    }

    private fun etag(properties: List<DavDiscovery.Element>): String {
        val tag = requireNotNull(properties.singleOrNull { it.matches(metadata, "getetag") })
        require(tag.children.isEmpty())
        return Dav.strong(tag.value())
    }

    private fun listing(): MutableMap<HttpUrl, String> {
        val xml = """<d:propfind xmlns:d="DAV:"><d:prop>
            <d:resourcetype/><d:getetag/></d:prop></d:propfind>"""
        val entries = mutableMapOf<HttpUrl, String>()
        var found = false
        for (row in query("PROPFIND", xml)) {
            val path = href(row)
            val properties = properties(row)
            val type = requireNotNull(properties.singleOrNull { it.matches(metadata, "resourcetype") })
            if (path == url.encodedPath || path == url.toString()) {
                require(!found && type.one(metadata, "collection") != null)
                found = true
            } else {
                require(type.one(metadata, "collection") == null)
                val child = Dav.child(login.url, path)
                require(entries.put(child, etag(properties)) == null)
            }
        }
        require(found)
        return entries
    }

    private fun snapshot(): List<String> {
        val pending = listing()
        val tag = if (cards) "addressbook-query" else "calendar-query"
        val filter = if (cards) "<c:filter/>" else """<c:filter><c:comp-filter name="VCALENDAR"/></c:filter>"""
        val xml = """<c:$tag xmlns:c="$format" xmlns:d="DAV:">
            <d:prop><d:getetag/><c:$data/></d:prop>$filter</c:$tag>"""
        val records = sortedMapOf<String, String>()
        for (row in query("REPORT", xml)) {
            val child = Dav.child(login.url, href(row))
            val properties = properties(row)
            require(pending.remove(child) == etag(properties))
            val content = requireNotNull(properties.singleOrNull { it.matches(format, data) })
            require(content.children.isEmpty() && content.text.isNotBlank())
            records[child.encodedPath] = content.text.toString()
        }
        require(pending.isEmpty())
        return records.values.toList()
    }

    fun export(): ByteArray {
        val documents = snapshot()
        if (documents.isEmpty()) throw EmptyDavCollection()
        return DavFileCodec.export(kind, documents)
    }

    fun preview(batch: DavFileBatch): DavFilePlan {
        val existing = DavFileCodec.existingIds(kind, snapshot())
        val entries = batch.records.filterNot { it.uid in existing }
        return DavFilePlan(this, entries, batch.duplicates + batch.records.size - entries.size,
            batch.rejected, batch.reasons)
    }

    private fun create(record: DavFileRecord) {
        val digest = MessageDigest.getInstance("SHA-256").digest(record.uid.toByteArray())
        val name = java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
        val child = Dav.child(login.url, name + if (cards) ".vcf" else ".ics")
        val media = if (cards) "text/vcard" else "text/calendar"
        val body = record.text.toRequestBody("$media; charset=utf-8".toMediaType())
        require(body.contentLength() in 1..DavFileCodec.MAX_BYTES.toLong())
        send(Request.Builder().url(child).header("If-None-Match", "*").put(body).build())
    }

    @JvmOverloads
    fun submit(plan: DavFilePlan, ensureActive: () -> Unit = {}): DavFileResult {
        require(plan.owner === this)
        check(plan.confirmed.compareAndSet(false, true))
        ensureActive()
        val existing = DavFileCodec.existingIds(kind, snapshot())
        for (entry in plan.entries) {
            ensureActive()
            if (entry.uid in existing) {
                plan.progress.skipped.incrementAndGet()
                continue
            }
            try {
                create(entry)
                plan.progress.imported.incrementAndGet()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return plan.progress.result(true)
            }
        }
        return plan.progress.result(false)
    }
}
