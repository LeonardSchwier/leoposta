package org.schwier.leoposta

import android.content.Intent
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.io.IOException
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Interceptor
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class DavCollectionsTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var account: Account
    private lateinit var data: JSONObject
    private lateinit var base: DavLogin
    private val refused = AtomicInteger()

    private fun entry(group: String, index: Int) = data.getJSONArray(group).getJSONObject(index)
    private fun named(slug: String) = base.copy(url = base.url + slug + "/")
    private fun login(group: String, index: Int) = named(entry(group, index).getString("slug"))
    private fun saved(kind: DavKind) = Dav.load(dav.context, account, kind)
    private fun fill(label: String, value: String) =
        dav.shown(hasText(label) and hasSetTextAction()).performTextReplacement(value)

    private fun showing(login: DavLogin, notice: String) {
        compose.waitUntil(180_000) {
            compose.onAllNodes(isDialog()).fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty() &&
                compose.onAllNodes(hasText("Neu") and isEnabled()).fetchSemanticsNodes(atLeastOneRootRequired = false).size == 1
        }
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        dav.shown(hasText(notice, substring = true))
        dav.shown(hasText(login.url))
    }

    private fun openCollections() {
        dav.click("Kalender & Kontakte")
    }

    private fun confirmSearch(login: DavLogin) {
        val inDialog = hasAnyAncestor(isDialog())
        dav.shown(hasText("Sammlungen suchen?") and inDialog)
        dav.shown(hasText(login.url) and inDialog)
        dav.shown(hasText("Suchen") and hasClickAction() and isEnabled() and inDialog).performClick()
        dav.shown(hasText("Sammlung auswählen") and inDialog)
    }

    private fun browse(login: DavLogin) {
        dav.click("Sammlung wechseln")
        confirmSearch(login)
    }

    private fun pick(title: String, login: DavLogin) {
        val choice = hasText(title) and hasText(login.url) and hasClickAction()
        val list = hasScrollToIndexAction() and hasAnyAncestor(isDialog())
        dav.shown(list).performScrollToNode(choice)
        dav.shown(choice).performClick()
        dav.shown(hasText("Als Standard verwenden?"))
        dav.shown(hasText(login.url, substring = true) and hasAnyAncestor(isDialog()))
    }

    private fun switch(original: DavLogin, group: String, kind: DavKind) {
        browse(original)
        val next = login(group, 1)
        pick(entry(group, 1).getString("name"), next)
        dav.click("Übernehmen")
        showing(next, "0 Einträge")
        check(saved(kind) == next)
    }

    private fun defaults() {
        val home = login("books", 0)
        val people = login("books", 1)
        val personal = login("calendars", 0)
        val work = login("calendars", 1)
        dav.launch(account, home, DavKind.Contact, expected = people) {
            try {
                Dav.save(dav.context, account, DavKind.Event, personal)
                dav.foldersFromInbox()
                openCollections()
                showing(home, "1 Eintrag")
                browse(home)
                pick(entry("books", 1).getString("name"), people)
                dav.click("Abbrechen")
                showing(home, "1 Eintrag")
                check(saved(DavKind.Contact) == home)
                dav.marker("Selection cancelled")
                for (attempt in 1..2) {
                    browse(home)
                    pick("Unavailable", named("unavailable"))
                    dav.click("Übernehmen")
                    showing(home, "Sammlung konnte nicht geöffnet werden.")
                    check(saved(DavKind.Contact) == home && refused.get() == attempt)
                }
                compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("Original Person"))
                dav.shown(hasText("Original Person"))
                compose.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
                switch(home, "books", DavKind.Contact)
                check(saved(DavKind.Event) == personal)
                dav.click("Kalender")
                showing(personal, "1 Eintrag")
                switch(personal, "calendars", DavKind.Event)
                dav.click("Zurück")
                openCollections()
                showing(people, "0 Einträge")
                dav.click("Neu")
                fill("Name", data.getString("contact"))
                dav.click("Speichern")
                showing(people, "1 Eintrag")
                dav.click("Kalender")
                showing(work, "0 Einträge")
                dav.click("Neu")
                fill("Titel", data.getString("event"))
                dav.click("Speichern")
                showing(work, "1 Eintrag")
                check(saved(DavKind.Contact) == people && saved(DavKind.Event) == work && saved(DavKind.Task) == null)
                dav.marker("Collection defaults saved")
            } finally {
                Dav.remove(dav.context, account, DavKind.Event)
            }
        }
    }

    private fun task(login: DavLogin, title: String) {
        dav.click("Neu")
        fill("Aufgabe", data.getString(title))
        dav.click("Speichern")
        showing(login, "Aufgabe gespeichert")
    }

    private fun lists() {
        val personal = login("calendars", 0)
        val first = login("tasks", 0)
        val second = login("tasks", 1)
        dav.launch(account, personal, DavKind.Event) {
            try {
                Dav.save(dav.context, account, DavKind.Task, first)
                dav.foldersFromInbox()
                openCollections()
                dav.click("Aufgaben")
                showing(first, "0 Einträge")
                task(first, "firstTask")
                switch(first, "tasks", DavKind.Task)
                task(second, "secondTask")
                dav.click("Kalender")
                showing(personal, "1 Eintrag")
                dav.click("Aufgaben")
                showing(second, "1 Eintrag")
                dav.marker("Task lists switched")
                browse(second)
                dav.click("Neue Aufgabenliste")
                dav.shown(hasText(base.url) and hasAnyAncestor(isDialog()))
                fill("Listenname", entry("calendars", 0).getString("name"))
                compose.onNodeWithText("Weiter").assertIsNotEnabled()
                fill("Listenname", data.getString("name"))
                dav.click("Weiter")
                dav.shown(hasText("Aufgabenliste anlegen?"))
                dav.shown(hasText(data.getString("name"), substring = true))
                dav.shown(hasText(base.url, substring = true) and hasAnyAncestor(isDialog()))
                dav.click("Anlegen")
                dav.shown(hasText("0 Einträge"))
                val created = requireNotNull(saved(DavKind.Task))
                check(created != first && created != second && created.url.startsWith(base.url))
                showing(created, "0 Einträge")
                task(created, "newTask")
                dav.click("Zurück")
                openCollections()
                dav.click("Aufgaben")
                showing(created, "1 Eintrag")
                check(saved(DavKind.Event) == personal && saved(DavKind.Contact) == null)
                dav.marker("VTODO collection created")
            } finally {
                Dav.remove(dav.context, account, DavKind.Task)
            }
        }
    }

    private class ListReceipt : EventListener() {
        val arrived = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val writes = AtomicInteger()
        val afterCreate = AtomicInteger()
        @Volatile private var confirmation: Call? = null
        @Volatile var released = false
        val destination get() = requireNotNull(confirmation).request().url.toString()

        override fun callStart(call: Call) {
            if (call.request().method == "MKCALENDAR") writes.incrementAndGet()
            else if (confirmation != null) afterCreate.incrementAndGet()
        }

        override fun responseHeadersEnd(call: Call, response: Response) {
            if (response.code == 201 && response.request.method == "MKCALENDAR") confirmation = call
        }

        override fun callEnd(call: Call) {
            if (call !== confirmation) return
            arrived.countDown()
            released = resume.await(150, TimeUnit.SECONDS)
        }
    }

    private fun searchLists() {
        openCollections()
        dav.click("Aufgaben")
        fill("Server- oder Sammlungs-URL", base.url)
        fill("DAV-Benutzername", base.user)
        fill("DAV-Passwort", base.password)
        dav.click("Sammlungen suchen")
        confirmSearch(base)
    }

    private fun lockAfterCreation(receipt: ListReceipt) {
        val personal = login("calendars", 0)
        dav.launch(account, personal, DavKind.Event) { activity ->
            try {
                val (files, session) = compose.runOnUiThread {
                    val registry = ViewModelProvider(activity)
                    registry[DavFileSession::class.java] to registry[DavSelectionSession::class.java]
                }
                val grant = compose.runOnUiThread { requireNotNull(files.access) }
                dav.foldersFromInbox()
                searchLists()
                dav.shown(hasText("Keine passende Sammlung gefunden."))
                dav.click("Neue Aufgabenliste")
                fill("Listenname", data.getString("name"))
                dav.click("Weiter")
                try {
                    dav.click("Anlegen")
                    compose.waitUntil(120_000) { receipt.arrived.count == 0L }
                    dav.shown(hasText("Anlegen") and hasClickAction()).assertIsNotEnabled()
                    check(compose.runOnUiThread { session.busy && activity.moveTaskToBack(true) })
                    compose.waitUntil(120_000) {
                        compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED && files.access == null }
                    }
                } finally {
                    receipt.resume.countDown()
                }
                compose.waitUntil(120_000) {
                    compose.runOnUiThread { !session.busy && session.pending(account, base, base.url) != null }
                }
                check(receipt.released && receipt.writes.get() == 1 && receipt.afterCreate.get() == 0)
                check(saved(DavKind.Task) == null && saved(DavKind.Event) == personal)
                dav.marker("Creation interrupted")
                dav.context.startActivity(Intent(dav.context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                dav.unlockFolders(account)
                check(compose.runOnUiThread { files.access != null && files.access !== grant })
                searchLists()
                dav.shown(hasText("Die letzte Erstellung wurde nicht bestätigt.", substring = true))
                dav.click("Ergebnis geprüft")
                compose.waitUntil(90_000) { compose.runOnUiThread { session.pending(account, base, base.url) == null } }
                val created = base.copy(url = receipt.destination)
                pick(data.getString("name"), created)
                dav.click("Übernehmen")
                showing(created, "0 Einträge")
                check(saved(DavKind.Task) == created && receipt.writes.get() == 1)
                dav.marker("Created list recovered")
            } finally {
                Dav.remove(dav.context, account, DavKind.Task)
            }
        }
    }

    @Test fun switchCollectionsFromTheUnlockedActivity() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated collection runner", args.containsKey("collectionRun"))
        val filter = Interceptor { chain ->
            val request = chain.request()
            check(request.url.host == "localhost" && request.url.port == 19986)
            if (request.method == "REPORT" && request.url.encodedPath.endsWith("/unavailable/")) {
                if (refused.incrementAndGet() == 1) throw IOException()
                val response = chain.proceed(request)
                response.close()
                check(response.code == 207)
                val denied = """<d:multistatus xmlns:d="DAV:" xmlns:a="urn:ietf:params:xml:ns:carddav">
                    <d:response><d:href>missing.vcf</d:href><d:propstat><d:prop><a:address-data/></d:prop>
                    <d:status>HTTP/1.1 403 Forbidden</d:status></d:propstat></d:response></d:multistatus>"""
                response.newBuilder().body(denied.toResponseBody()).build()
            } else chain.proceed(request)
        }
        val receipt = if (args.getString("collectionPhase") == "lock") ListReceipt() else null
        dav = DeviceDav(compose, "collection", listener = receipt, interceptor = filter)
        val owner = "collections-" + dav.run
        account = Account("$owner@example.test", "pass", "localhost", "localhost", 1, 1)
        base = DavLogin("https://localhost:19986/$owner/", owner, "pass")
        val encoded = requireNotNull(args.getString("collectionData"))
        require(encoded.length in 1..8192)
        data = JSONObject(Base64.getUrlDecoder().decode(encoded).decodeToString())
        when (args.getString("collectionPhase")) {
            "defaults" -> defaults()
            "lists" -> lists()
            "lock" -> lockAfterCreation(requireNotNull(receipt))
            else -> error("Unknown collection phase")
        }
    }
}
