package org.schwier.leoposta

import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID
import java.util.concurrent.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.HttpUrl

internal const val subscriptionLimit = 10

internal class CalendarChanged : Exception()

internal interface CalendarFiles {
    val lock: Any
    fun owner(): String
    fun list(): List<DavFeed>
    fun save(all: List<DavFeed>)
    fun readCopy(id: String): String
    fun writeCopy(id: String, text: String)
    fun deleteCopy(id: String)
}

internal class CalendarPage(val feed: DavFeed, val events: List<DavDocument>, val stale: Boolean = false)

private val clockText = DateTimeFormatter.ofPattern("HH:mm:ss", Locale.ROOT)

internal fun DavDay.subscriptionStart(): String {
    val extra = addition
    val time = when {
        extra == null -> document.field("DTSTART").drop(10).trim()
        extra.allDay -> ""
        else -> extra.value.format(clockText) + if (extra.utc) "Z" else ""
    }
    return if (time.isEmpty()) date.toString() else "$date $time"
}

internal suspend fun <T> calendarOperation(action: ((Call) -> Unit) -> T): T =
    suspendCancellableCoroutine { result ->
        result.resumeWith(runCatching {
            action { call -> result.invokeOnCancellation { call.cancel() } }
        })
    }

internal class CalendarLibrary(
    private val files: CalendarFiles,
    private val clock: () -> Long,
    private val download: (HttpUrl) -> String,
    private val checkActive: () -> Unit
) {
    fun list(): List<DavFeed> = synchronized(files.lock) { files.list() }

    private fun title(value: String): String {
        require(value.length <= 160 && value.isNotBlank() && value.none(Char::isISOControl))
        return value.trim()
    }

    private fun current(feed: DavFeed): List<DavFeed> {
        val entries = files.list()
        if (feed !in entries) throw CalendarChanged()
        return entries
    }

    private fun requireSlot(entries: List<DavFeed>, url: String) {
        require(entries.size < subscriptionLimit && entries.none { it.url == url })
    }

    fun rename(feed: DavFeed, name: String): DavFeed = synchronized(files.lock) {
        val renamed = feed.copy(name = title(name))
        val entries = current(feed)
        checkActive()
        files.save(entries.map { if (it == feed) renamed else it })
        renamed
    }

    fun remove(feed: DavFeed) = synchronized(files.lock) {
        val entries = current(feed)
        checkActive()
        files.save(entries - feed)
        files.deleteCopy(feed.id)
    }

    fun add(name: String?, address: String): CalendarPage {
        val label = name?.let(::title)
        val url = subscriptionUrl(address)
        val owner = synchronized(files.lock) {
            requireSlot(files.list(), url.toString())
            files.owner()
        }
        checkActive()
        val text = download(url)
        checkActive()
        val events = subscribedEvents(text, checkActive)
        val selected = label ?: subscriptionTitle(text) ?: url.host.take(160)
        return publish(owner, null, selected, url.toString(), text, events)
    }

    private fun checkOwner(owner: String) {
        checkActive()
        if (owner != files.owner()) throw CalendarChanged()
    }

    private fun read(feed: DavFeed, owner: String, stale: Boolean): CalendarPage {
        val text = synchronized(files.lock) {
            checkOwner(owner)
            current(feed)
            files.readCopy(feed.id)
        }
        checkActive()
        val events = subscribedEvents(text, checkActive)
        synchronized(files.lock) {
            checkOwner(owner)
            current(feed)
        }
        return CalendarPage(feed, events, stale)
    }

    fun open(feed: DavFeed): CalendarPage {
        val url = subscriptionUrl(feed.url)
        val owner = synchronized(files.lock) {
            checkActive()
            current(feed)
            files.owner()
        }
        val fresh = !subscriptionDue(feed.saved, clock())
        if (fresh) {
            try {
                return read(feed, owner, stale = false)
            } catch (e: Exception) {
                if (e is CancellationException || e is CalendarChanged) throw e
            }
        }
        checkActive()
        val text: String
        val events: List<DavDocument>
        try {
            text = download(url)
            checkActive()
            events = subscribedEvents(text, checkActive)
        } catch (e: Exception) {
            checkActive()
            if (e is CancellationException || e is CalendarChanged || fresh || feed.saved < 0) throw e
            return read(feed, owner, stale = true)
        }
        return publish(owner, feed, feed.name, feed.url, text, events)
    }

    private fun publish(
        owner: String, previous: DavFeed?, name: String, url: String, text: String, events: List<DavDocument>
    ): CalendarPage {
        val saved = clock()
        require(saved >= 0)
        val next = DavFeed(UUID.randomUUID().toString(), name, url, saved)
        synchronized(files.lock) {
            checkOwner(owner)
            val updated = if (previous == null) {
                val entries = files.list()
                requireSlot(entries, url)
                entries + next
            } else {
                current(previous).map { if (it == previous) next else it }
            }
            try {
                files.writeCopy(next.id, text)
                checkActive()
                files.save(updated)
            } catch (e: Exception) {
                try {
                    if (files.list().none { it.id == next.id }) files.deleteCopy(next.id)
                } catch (cleanup: Exception) {
                    if (cleanup !== e) e.addSuppressed(cleanup)
                }
                throw e
            }
            if (previous != null) files.deleteCopy(previous.id)
        }
        return CalendarPage(next, events)
    }
}
