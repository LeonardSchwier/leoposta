package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.net.InetAddress
import java.net.Proxy
import java.time.Instant
import java.time.LocalDate
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import okhttp3.Call
import okhttp3.Dns
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class FeedDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var data: JSONObject
    private val calls = AtomicInteger()
    private val partial = AtomicReference<Call>()

    @Test fun subscribeRefreshAndRemoveReadOnlyCalendar() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated subscription runner", args.containsKey("feedRun"))
        val atLimit = args.containsKey("feedCapacity")
        if (atLimit) require(args.getString("feedCapacity") == "true")
        dav = DeviceDav(compose, "feed")
        val owner = "feed-" + dav.run
        val account = Account("$owner@example.test", "pass", "localhost", "localhost", 1, 1)
        val encoded = requireNotNull(args.getString("feedData"))
        require(encoded.length <= 8192)
        data = JSONObject(Base64.getUrlDecoder().decode(encoded).decodeToString(throwOnInvalidSequence = true))
        val start = Instant.parse(data.getString("instant")).toEpochMilli()
        val now = AtomicLong(start)
        val interval = data.getLong("refreshMs")
        require(data.getInt("version") == 1 && interval == 3_600_000L)
        require(data.getString("host") == "calendar.example.test" && data.getString("path") == "/garden.ics")
        val login = DavLogin("https://localhost:19969/$owner/schedule/", owner, "pass")
        val cert = requireNotNull(args.getString("feedCert"))
        val http = OkHttpClient.Builder().sslSocketFactory(dav.tls.socketFactory, dav.device.loopbackTrust(cert))
            .proxy(Proxy.NO_PROXY)
            .dns(object : Dns {
                override fun lookup(hostname: String): List<InetAddress> {
                    require(hostname == "localhost")
                    return listOf(InetAddress.getByName("127.0.0.1"))
                }
            })
            .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()
        fun fetch(url: HttpUrl, observe: (Call) -> Unit): String {
            val number = calls.incrementAndGet()
            check(number <= if (atLimit) 1 else 5)
            check(url.toString() == "https://" + data.getString("host") + data.getString("path"))
            val loopback = url.newBuilder().host("localhost").port(19968).build()
            val request = Request.Builder().url(loopback).header("Accept", "text/calendar").build()
            val client = if (number == 5) http.newBuilder().readTimeout(90, TimeUnit.SECONDS).build() else http
            val call = client.newCall(request)
            observe(call)
            return call.execute().use { response ->
                check(response.code == 200)
                val source = requireNotNull(response.body).source()
                if (number == 5) {
                    check(source.request(1L))
                    check(partial.compareAndSet(null, call))
                }
                require(!source.request(2_097_153L))
                source.readUtf8()
            }
        }
        try {
            dav.launch(account, login, DavKind.Event) { activity ->
                val source = CalendarSource(now::get, ::fetch)
                val factory = object : ViewModelProvider.Factory {
                    override fun <T : ViewModel> create(modelClass: Class<T>): T {
                        check(modelClass == CalendarSource::class.java)
                        return requireNotNull(modelClass.cast(source))
                    }
                }
                compose.runOnIdle {
                    check(ViewModelProvider(activity, factory)[CalendarSource::class.java] === source)
                }
                val storage = DavSubscriptions(dav.context, account)
                try {
                    check(storage.list().isEmpty())
                    dav.foldersFromInbox()
                    if (atLimit) {
                        capacity(storage, now, source)
                    } else {
                        journey(now, start, interval)
                        check(storage.list().isEmpty())
                    }
                } finally {
                    if (Vault.accounts(dav.context) == listOf(account)) storage.clear()
                }
            }
        } finally {
            http.connectionPool.evictAll()
            http.dispatcher.executorService.shutdown()
        }
        check(Vault.accounts(dav.context).isEmpty())
        dav.marker(if (atLimit) "Verified calendar capacity" else "Verified calendar subscription")
    }

    private fun capacity(storage: DavSubscriptions, now: AtomicLong, source: CalendarSource) {
        val maximum = data.getInt("maxSubscriptions")
        require(maximum == 10)
        val empty = data.getString("empty")
        val seeds = storage.library(CalendarSource(now::get) { _, _ -> empty }) {}
        val host = data.getString("host")
        val name = data.getString("name")
        val url = "https://" + host + data.getString("path")
        val address = "HTTPS- oder webcal-Adresse"
        val available = "${maximum - 1} von $maximum Kalendern"
        val full = "$maximum von $maximum Kalendern"
        val initial = (1 until maximum).map { index ->
            seeds.add("Calendar $index", "https://$host/seed-$index.ics").feed
        }
        check(storage.list() == initial && initial.all { storage.readCopy(it.id) == empty })
        check(calls.get() == 0)
        fun input(label: String) = hasText(label) and hasSetTextAction() and isEnabled()
        fun top() = dav.shown(hasScrollToIndexAction()).performScrollToIndex(0)
        fun atCapacity() {
            top()
            dav.shown(hasText(full))
            compose.onAllNodes(hasSetTextAction()).assertCountEquals(0)
            compose.onNodeWithText("Abonnieren").assertDoesNotExist()
            dav.shown(hasText(name))
        }
        dav.click("Kalender & Kontakte")
        dav.click("Kalender")
        dav.shown(hasText("0 Einträge"))
        dav.click("Kalenderabonnements")
        dav.shown(hasText(available))
        dav.shown(input("Name"))
        dav.shown(input(address)).performClick().performTextReplacement(url)
        dav.click("Abonnieren")
        dav.shown(hasText(host, substring = true) and hasAnyAncestor(isDialog()))
        check(calls.get() == 0)
        dav.click("Verbinden")
        dav.shown(hasText("Keine Termine in diesem Monat"))
        dav.shown(hasText(name))
        dav.shown(hasText("0 Einträge"))
        check(calls.get() == 1)
        dav.click("Zurück")
        atCapacity()
        val entries = storage.list()
        check(entries.size == maximum && entries.dropLast(1) == initial)
        check(entries.last().name == name && entries.last().url == url)
        dav.click("Zurück")
        dav.shown(hasText("0 Einträge"))
        dav.click("Kalenderabonnements")
        dav.shown(hasText(full))
        atCapacity()
        check(storage.list() == entries && calls.get() == 1)
        val library = storage.library(source) {}
        val refused = try {
            library.add("Eleventh", "https://$host/eleventh.ics")
            false
        } catch (_: IllegalArgumentException) {
            true
        }
        check(refused && calls.get() == 1 && storage.list() == entries)
        top()
        dav.shown(hasText(name))
        compose.onAllNodes(hasText("Entfernen") and hasClickAction() and isEnabled()).onFirst()
            .performScrollTo().assertIsDisplayed().performClick()
        dav.shown(hasText("Abo und Kopie löschen?"))
        dav.shown(hasText(name) and hasAnyAncestor(isDialog()))
        dav.shown(hasText("Entfernen") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        dav.shown(hasText(available))
        top()
        check(storage.list() == initial)
        compose.onNodeWithText(name).assertDoesNotExist()
        dav.shown(input("Name")).performClick().performTextReplacement(name)
        dav.shown(input(address)).performClick().performTextReplacement(url)
        dav.shown(hasText("Abonnieren") and hasClickAction() and isEnabled())
        check(calls.get() == 1)
    }

    private fun journey(now: AtomicLong, start: Long, interval: Long) {
        val name = data.getString("name")
        val renamed = data.getString("renamed")
        val host = data.getString("host")
        val first = data.getString("first")
        val second = data.getString("second")
        val day = LocalDate.parse(data.getString("day"))
        val capacity = data.getInt("maxSubscriptions")
        require(capacity == 10)
        val empty = "0 von $capacity Kalendern"
        val single = "1 von $capacity Kalendern"
        val stale = "Abruf fehlgeschlagen · gespeicherte Ansicht"
        fun count(expected: Int) {
            compose.waitForIdle()
            check(calls.get() == expected) { "Expected $expected provider requests, observed ${calls.get()}" }
        }
        fun field(label: String) = hasText(label) and hasSetTextAction()
        fun input(label: String, value: String) {
            val node = dav.shown(field(label) and isEnabled()).performClick()
            node.performTextReplacement(value)
        }
        fun subscribe() {
            dav.click("Abonnieren")
            dav.shown(hasText("Kalender abonnieren?"))
            dav.shown(hasText(host, substring = true) and hasAnyAncestor(isDialog()))
            compose.onAllNodes(hasText(data.getString("url"), substring = true) and hasAnyAncestor(isDialog()))
                .assertCountEquals(0)
            compose.onAllNodes(hasText(data.getString("path"), substring = true) and hasAnyAncestor(isDialog()))
                .assertCountEquals(0)
        }
        fun detail(title: String, event: String, expected: Int, warning: Boolean = false) {
            dav.shown(hasText(title) and !hasSetTextAction())
            dav.shown(hasText("Schreibgeschützt", substring = true))
            dav.shown(hasText(if (warning) stale else if (event == second) "2 Einträge" else "1 Eintrag"))
            val list = dav.shown(hasScrollToIndexAction())
            list.performScrollToNode(hasText(day.toString(), substring = true))
            dav.shown(hasText(day.toString(), substring = true))
            list.performScrollToNode(hasText(event))
            dav.shown(hasText(event))
            compose.onNodeWithText(if (event == first) second else first).assertDoesNotExist()
            compose.onNodeWithText("Bearbeiten").assertDoesNotExist()
            compose.onNodeWithText("Löschen").assertDoesNotExist()
            if (event == second) {
                val extra = day.plusDays(1).toString() + " 15:00:00"
                list.performScrollToNode(hasText(extra))
                dav.shown(hasText(extra))
                list.performScrollToNode(hasText("Additional visit"))
                dav.shown(hasText("Additional visit"))
                list.performScrollToIndex(0)
            }
            count(expected)
            dav.click("Zurück")
            dav.shown(hasText(single))
            dav.shown(hasText(title) and !hasSetTextAction())
            dav.shown(hasText(host))
            count(expected)
        }
        dav.click("Kalender & Kontakte")
        dav.click("Kalender")
        dav.shown(hasText("0 Einträge"))
        dav.click("Kalenderabonnements")
        dav.shown(hasText(empty))
        input("Name", name)
        input("HTTPS- oder webcal-Adresse", data.getString("url"))
        subscribe()
        dav.click("Abbrechen")
        dav.shown(hasText(empty))
        count(0)
        subscribe()
        dav.click("Verbinden")
        dav.shown(hasText("Kalender konnte nicht geladen werden.", substring = true))
        dav.shown(hasText(empty))
        dav.shown(field("Name") and hasText(name))
        count(1)
        subscribe()
        dav.click("Verbinden")
        detail(name, first, 2)
        dav.click("Umbenennen")
        input("Neuer Name", renamed)
        dav.click("Speichern")
        dav.shown(hasText(renamed) and !hasSetTextAction())
        compose.onNodeWithText(name).assertDoesNotExist()
        count(2)
        now.set(start + interval - 1)
        dav.click("Öffnen")
        detail(renamed, first, 2)
        now.set(start + interval)
        dav.click("Öffnen")
        detail(renamed, second, 3)
        now.set(start + 2 * interval)
        dav.click("Öffnen")
        detail(renamed, second, 4, warning = true)
        dav.click("Entfernen")
        dav.shown(hasText("Abo und Kopie löschen?"))
        dav.click("Abbrechen")
        dav.shown(hasText(renamed) and !hasSetTextAction())
        dav.shown(hasText(single))
        count(4)
        dav.click("Entfernen")
        dav.shown(hasText("Abo und Kopie löschen?"))
        dav.shown(hasText("Entfernen") and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        dav.shown(hasText(empty))
        compose.onNodeWithText(renamed).assertDoesNotExist()
        count(4)
        input("Name", name)
        input("HTTPS- oder webcal-Adresse", data.getString("url"))
        subscribe()
        dav.click("Verbinden")
        compose.waitUntil(120_000) { partial.get() != null }
        dav.click("Zurück")
        dav.shown(hasText("0 Einträge"))
        compose.waitUntil(20_000) { partial.get().isCanceled() }
        count(5)
        dav.marker("Cancelled partial calendar download")
    }
}
