package org.schwier.leoposta

import android.content.Context
import android.util.AtomicFile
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
    val target = if (address.startsWith("webcal://", true)) "https://" + address.drop(9) else address
    val uri = URI.create(target)
    require(uri.scheme.equals("https", true) && uri.rawUserInfo == null && uri.host != null && uri.rawFragment == null)
    val url = target.toHttpUrl()
    require(url.port == 443 && '.' in url.host && !url.host.endsWith(".local"))
    return url
}

internal fun subscriptionDue(fetched: Long, now: Long) =
    fetched < 0 || now < fetched || now - fetched >= 3600000L

internal fun subscribedEvents(text: String): List<DavDocument> {
    require(text.length <= feedLimit && text.toByteArray().size <= feedLimit)
    val lines = unfoldDav(text)
    require(lines.size <= 100000 && lines.first().equals("BEGIN:VCALENDAR", true) && lines.last().equals("END:VCALENDAR", true))
    val ranges = davRanges(lines, "VEVENT")
    require(ranges.size <= 5000)
    val events = linkedMapOf<String, MutableList<String>>()
    for (range in ranges) {
        val event = lines.slice(range)
        val uid = event.firstOrNull { key(it) == "UID" }?.substringAfter(':').orEmpty()
        val group = events.getOrPut(uid.ifBlank { "missing-${range.first}" }) { mutableListOf() }
        group.addAll(event)
    }
    return events.values.map { group ->
        val raw = group.joinToString("\r\n", "BEGIN:VCALENDAR\r\nVERSION:2.0\r\n", "\r\nEND:VCALENDAR\r\n")
        DavDocument(raw, DavKind.Event)
    }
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

private fun fetchPublic(url: HttpUrl): String {
    val client = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).callTimeout(25, TimeUnit.SECONDS)
        .dns(object : Dns {
            override fun lookup(hostname: String): List<InetAddress> =
                Dns.SYSTEM.lookup(hostname).filter(::publicFeedAddress).also { require(it.isNotEmpty()) }
        })
        .build()
    try {
        val request = Request.Builder().url(url).header("Accept", "text/calendar").get().build()
        return client.newCall(request).execute().use { response ->
            require(response.code == 200)
            val source = requireNotNull(response.body).source()
            require(!source.request(feedLimit + 1L))
            source.readUtf8()
        }
    } finally {
        client.connectionPool.evictAll()
    }
}

internal class DavFeed(val id: String, val name: String, val url: String, val saved: Long)

internal class DavSubscriptions(private val context: Context, private val account: Account) {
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
    }

    private fun read(id: String): String {
        val payload = file(id).openRead().use {
            require(it.channel.size() in 28L..(feedLimit.toLong() + 28))
            it.readBytes()
        }
        val decrypt = cipher(id, payload.copyOfRange(0, 12))
        return decrypt.doFinal(payload, 12, payload.size - 12).decodeToString()
    }

    fun list(): List<DavFeed> = synchronized(lock) {
        val records = try {
            JSONArray(read("index"))
        } catch (_: java.io.FileNotFoundException) {
            return@synchronized emptyList()
        }
        require(records.length() <= 10)
        List(records.length()) { i ->
            val entry = records.getJSONArray(i)
            DavFeed(UUID.fromString(entry.getString(0)).toString(), entry.getString(1), entry.getString(2), entry.getLong(3))
        }
    }

    private fun save(all: List<DavFeed>) {
        val records = JSONArray()
        for (entry in all) records.put(JSONArray().put(entry.id).put(entry.name).put(entry.url).put(entry.saved))
        write("index", records.toString())
    }

    fun add(name: String, url: String) = synchronized(lock) {
        require(name.isNotBlank() && name.length <= 160 && name.none(Char::isISOControl))
        val normalized = subscriptionUrl(url).toString()
        val old = list()
        require(old.size < 10 && old.none { it.url == normalized })
        save(old + DavFeed(UUID.randomUUID().toString(), name, normalized, -1))
    }

    fun remove(feed: DavFeed) = synchronized(lock) {
        save(list().filterNot { it.id == feed.id })
        file(feed.id).delete()
    }

    fun clear() = synchronized(lock) { directory.deleteRecursively() }

    fun refresh(feed: DavFeed): Pair<List<DavDocument>, Boolean> {
        val now = System.currentTimeMillis()
        if (subscriptionDue(feed.saved, now)) {
            try {
                val text = fetchPublic(subscriptionUrl(feed.url))
                val events = subscribedEvents(text)
                synchronized(lock) {
                    val current = list()
                    require(current.any { it.id == feed.id })
                    write(feed.id, text)
                    save(current.map { if (it.id == feed.id) DavFeed(it.id, it.name, it.url, now) else it })
                }
                return events to false
            } catch (e: Exception) {
                if (feed.saved < 0) throw e
                return subscribedEvents(read(feed.id)) to true
            }
        }
        return subscribedEvents(read(feed.id)) to false
    }

    private companion object {
        val lock = Any()
    }
}
