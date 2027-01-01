package org.schwier.leoposta

import android.content.Context
import android.util.AtomicFile
import androidx.lifecycle.ViewModel
import okhttp3.Call
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONArray
import java.net.InetAddress
import java.net.URI
import java.security.MessageDigest
import java.util.UUID
import java.util.concurrent.TimeUnit
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

private const val feedLimit = 2 * 1024 * 1024

internal fun subscriptionUrl(address: String): HttpUrl {
    require(address.length in 1..4096 && address.none { it.isISOControl() })
    val target = if (address.startsWith("webcal://", true) || address.startsWith("webcals://", true)) {
        "https://" + address.substringAfter("://")
    } else address
    val uri = URI.create(target)
    require(uri.scheme.equals("https", true) && uri.rawUserInfo == null && uri.host != null && uri.rawFragment == null)
    val url = target.toHttpUrl()
    require(url.toString().length <= 4096)
    val host = url.host.removeSuffix(".")
    require(url.port == 443 && '.' in host && ':' !in host)
    require(host.substringAfterLast('.').any { it in 'a'..'z' })
    require(!host.endsWith(".local") && !host.endsWith(".localhost"))
    return url
}

internal fun subscriptionDue(fetched: Long, now: Long) =
    fetched < 0 || now < fetched || now - fetched >= 3600000L

private fun calendarEnvelope(lines: List<String>) {
    require(lines.size in 2..100000 && lines.first().equals("BEGIN:VCALENDAR", true) &&
        lines.last().equals("END:VCALENDAR", true))
    val parts = ArrayDeque<String>()
    for (i in 1 until lines.lastIndex) {
        val line = lines[i]
        when {
            line.startsWith("BEGIN:", true) -> {
                val type = line.substringAfter(':').uppercase()
                require(parts.size < 63 && type.isNotEmpty() && type != "VCALENDAR")
                require(type.all { it in 'A'..'Z' || it in '0'..'9' || it == '-' })
                require(type != "VEVENT" || parts.isEmpty())
                parts.addLast(type)
            }
            line.startsWith("END:", true) -> {
                require(parts.removeLastOrNull() == line.substringAfter(':').uppercase())
            }
        }
    }
    require(parts.isEmpty())
}

internal fun subscribedEvents(text: String, checkActive: () -> Unit = {}): List<DavDocument> {
    require(text.length <= feedLimit && text.toByteArray().size <= feedLimit)
    val lines = unfoldDav(text.removePrefix("\uFEFF"))
    calendarEnvelope(lines)
    val ranges = davRanges(lines, "VEVENT")
    require(ranges.size <= 5000)
    val events = linkedMapOf<String, MutableList<String>>()
    for (range in ranges) {
        checkActive()
        val event = lines.slice(range)
        val uid = event.firstOrNull { key(it) == "UID" }?.substringAfter(':').orEmpty()
        val group = events.getOrPut(uid.ifBlank { "missing-${range.first}" }) { mutableListOf() }
        group.addAll(event)
    }
    return events.values.map { group ->
        checkActive()
        val raw = group.joinToString("\r\n", "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n", "\r\nEND:VCALENDAR\r\n")
        DavDocument(raw, DavKind.Event)
    }
}

internal fun subscriptionTitle(text: String): String? {
    val property = unfoldDav(text.removePrefix("\uFEFF")).asSequence()
        .takeWhile { !it.startsWith("BEGIN:VEVENT", true) }
        .firstOrNull { it.startsWith("X-WR-CALNAME:", true) || it.startsWith("X-WR-CALNAME;", true) }
        ?: return null
    val value = runCatching { FileProperty(property).value }.getOrNull() ?: return null
    val title = unescapeDavText(value).replace(Regex("""\p{Cc}+"""), " ").trim().take(80)
    return title.dropLastWhile(Char::isHighSurrogate).ifBlank { null }
}

internal fun publicFeedAddress(address: InetAddress): Boolean {
    if (address.isSiteLocalAddress || address.isLoopbackAddress || address.isAnyLocalAddress ||
        address.isLinkLocalAddress || address.isMulticastAddress) return false
    val raw = address.address
    val first = raw[0].toInt() and 255
    val second = raw[1].toInt() and 255
    if (raw.size == 16) return first in 0x20..0x3f && !(first == 0x20 && second == 0x02)
    return first in 1..223 && !(first == 100 && second in 64..127) && !(first == 198 && second in 18..19)
}

private fun fetchPublic(url: HttpUrl, observe: (Call) -> Unit): String {
    val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(25, TimeUnit.SECONDS)
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> =
                Dns.SYSTEM.lookup(hostname).filter(::publicFeedAddress).also { require(it.isNotEmpty()) }
        })
        .build()
    try {
        val request = Request.Builder().url(url).header("Accept", "text/calendar").get().build()
        return client.newCall(request).also(observe).execute().use { response ->
            require(response.code == 200)
            val source = requireNotNull(response.body).source()
            require(!source.request(feedLimit + 1L))
            source.readUtf8()
        }
    } finally {
        client.connectionPool.evictAll()
    }
}

internal data class DavFeed(val id: String, val name: String, val url: String, val saved: Long) {
    val host = try { subscriptionUrl(url).host } catch (_: IllegalArgumentException) { null }
    override fun toString() = "DavFeed(redacted)"
}

internal class CalendarSource(
    val clock: () -> Long = System::currentTimeMillis,
    val fetch: (HttpUrl, (Call) -> Unit) -> String = ::fetchPublic
) : ViewModel()

internal class DavSubscriptions(private val context: Context, private val account: Account) : CalendarFiles {
    override val lock: Any get() = Vault
    override fun owner() = Vault.accountKeyId(context, account) ?: throw CalendarChanged()

    fun library(source: CalendarSource, observe: (Call) -> Unit = {}, checkActive: () -> Unit) =
        CalendarLibrary(this, source.clock, { url -> source.fetch(url, observe) }, checkActive)

    private val scope = JSONArray().put("dav-feed-v1").put(account.imap).put(account.imapPort)
        .put(account.email).toString().toByteArray()
    private val hash = MessageDigest.getInstance("SHA-256").digest(scope).joinToString("") { "%02x".format(it) }
    private val directory = context.noBackupFilesDir.resolve("dav-public-$hash")
    private fun file(id: String) = AtomicFile(directory.resolve(id))
    private fun cipher(id: String, iv: ByteArray? = null) = Cipher.getInstance("AES/GCM/NoPadding").apply {
        val key = requireNotNull(Vault.keyFor(context, account))
        if (iv == null) init(Cipher.ENCRYPT_MODE, key)
        else init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        updateAAD(scope)
        updateAAD(id.toByteArray())
    }

    private fun write(id: String, text: String) {
        val encrypt = cipher(id)
        val encrypted = encrypt.iv + encrypt.doFinal(text.toByteArray())
        val target = file(id)
        val stream = target.startWrite()
        try {
            stream.write(encrypted)
            target.finishWrite(stream)
        } catch (e: Exception) {
            target.failWrite(stream)
            throw e
        }
        check(target.openRead().use {
            it.channel.size() == encrypted.size.toLong() && it.readBytes().contentEquals(encrypted)
        })
    }

    private fun read(id: String): String {
        val payload = file(id).openRead().use {
            require(it.channel.size() in 28L..(feedLimit.toLong() + 28))
            it.readBytes()
        }
        val decrypt = cipher(id, payload.copyOfRange(0, 12))
        return decrypt.doFinal(payload, 12, payload.size - 12).decodeToString(throwOnInvalidSequence = true)
    }

    override fun list(): List<DavFeed> = synchronized(lock) {
        if (!storedValue(file("index").baseFile)) return@synchronized emptyList()
        val records = JSONArray(read("index"))
        require(records.length() <= subscriptionLimit)
        val seen = mutableSetOf<String>()
        val urls = mutableSetOf<String>()
        List(records.length()) { i ->
            val entry = records.getJSONArray(i)
            val id = UUID.fromString(entry.getString(0)).toString()
            val name = entry.getString(1)
            val url = entry.getString(2)
            val saved = entry.getLong(3)
            require(seen.add(id) && urls.add(url))
            require(name.isNotBlank() && name.length <= 160 && name.none(Char::isISOControl))
            require(saved >= -1)
            DavFeed(id, name, url, saved)
        }
    }

    override fun save(all: List<DavFeed>) {
        val records = JSONArray()
        for (entry in all) records.put(JSONArray().put(entry.id).put(entry.name).put(entry.url).put(entry.saved))
        write("index", records.toString())
    }

    private fun copyName(id: String) = UUID.fromString(id).toString()

    override fun writeCopy(id: String, text: String) = write(copyName(id), text)
    override fun readCopy(id: String) = read(copyName(id))
    override fun deleteCopy(id: String) = file(copyName(id)).delete()

    fun clear() = synchronized(lock) { directory.deleteRecursively() }
}
