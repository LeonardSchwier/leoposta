package org.schwier.leoposta

import android.content.Intent
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Base64
import java.util.concurrent.CancellationException
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class OfflineDavDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var account: Account
    private lateinit var data: JSONObject
    private lateinit var base: DavLogin

    @Test fun offline() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated Android offline runner", args.containsKey("offlineRun"))
        val network = OfflineNetwork()
        dav = DeviceDav(compose, "offline", interceptor = network)
        dav.device.checkEmulator()
        account = Account("offline-${dav.run}@example.test", "pass", "localhost", "localhost", 1, 1)
        val encoded = requireNotNull(args.getString("offlineData"))
        require(encoded.length in 1..8192)
        data = JSONObject(Base64.getUrlDecoder().decode(encoded).decodeToString())
        check(data.getInt("version") == 1)
        base = DavLogin("https://localhost:19985/offline-${dav.run}/", "offline-${dav.run}", "pass")
        when (args.getString("offlinePhase")) {
            "storage" -> storage()
            "access" -> access(network)
            "parallel" -> parallel(network)
            "contact" -> application(DavKind.Contact, network)
            "event" -> application(DavKind.Event, network)
            "task" -> application(DavKind.Task, network)
            else -> error("Unknown offline scenario")
        }
    }

    private class HeldResponse(val method: String) {
        private val release = java.util.concurrent.CountDownLatch(1)
        @Volatile var entered = false
        @Volatile var finished = false

        fun hold() {
            entered = true
            try {
                check(release.await(300, java.util.concurrent.TimeUnit.SECONDS))
            } finally {
                finished = true
            }
        }

        fun resume() { release.countDown() }
    }

    private class OfflineNetwork : okhttp3.Interceptor {
        @Volatile var denyNext = false
        private val next = java.util.concurrent.atomic.AtomicReference<HeldResponse?>()

        fun waiting(method: String = "REPORT", action: (HeldResponse) -> Unit) {
            val report = HeldResponse(method)
            check(next.compareAndSet(null, report))
            try {
                action(report)
            } finally {
                next.compareAndSet(report, null)
                report.resume()
            }
        }

        @Volatile var disconnected = false
        @Volatile var loseReceipt = false
        val blocked = java.util.concurrent.atomic.AtomicInteger()
        val accepted = java.util.concurrent.atomic.AtomicInteger()

        override fun intercept(chain: okhttp3.Interceptor.Chain): okhttp3.Response {
            if (disconnected) {
                blocked.incrementAndGet()
                throw java.io.IOException()
            }
            val request = chain.request()
            val response = chain.proceed(request)
            if (request.method == "REPORT" && response.isSuccessful) {
                if (denyNext) {
                    denyNext = false
                    return response.newBuilder().code(401).message("Denied").build()
                }
            }
            if (request.method == "PUT" && response.isSuccessful) {
                accepted.incrementAndGet()
                if (loseReceipt) {
                    response.close()
                    throw java.io.IOException()
                }
            }
            val waiting = next.get()
            if (response.isSuccessful && waiting?.method == request.method && next.compareAndSet(waiting, null)) {
                try {
                    waiting.hold()
                } catch (e: Exception) {
                    response.close()
                    throw e
                }
            }
            return response
        }
    }

    private fun open(kind: DavKind) {
        dav.click("Kalender & Kontakte")
        if (kind != DavKind.Contact) dav.click(kind.label)
        dav.click("Offline-Kopie")
    }

    private fun fill(label: String, text: String) =
        dav.shown(hasText(label) and hasSetTextAction()).performTextReplacement(text)

    private fun readLocal(activity: MainActivity, login: DavLogin, kind: DavKind): OfflineDavCopy {
        val grant = compose.runOnUiThread { requireNotNull(ViewModelProvider(activity)[DavFileSession::class.java].access) }
        return requireNotNull(OfflineDavStore(dav.context, account, kind, login, grant::checkActive).load())
    }

    private fun lock(activity: MainActivity, kind: DavKind = DavKind.Task) {
        val files = compose.runOnUiThread { ViewModelProvider(activity)[DavFileSession::class.java] }
        val original = compose.runOnUiThread { requireNotNull(files.access) }
        check(compose.runOnUiThread { activity.moveTaskToBack(true) })
        compose.waitUntil(120_000) {
            compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED && files.access == null }
        }
        assertThrows(CancellationException::class.java) { original.checkActive() }
        if (kind == DavKind.Task) dav.marker("Offline task locked")
        dav.context.startActivity(Intent(dav.context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        dav.unlockFolders(account)
        check(compose.runOnUiThread { files.access != null && files.access !== original })
        open(kind)
    }

    private fun upload() {
        dav.click("Übertragen")
        dav.shown(hasText("Änderung übertragen?"))
        dav.click("Jetzt übertragen")
    }

    private fun application(kind: DavKind, network: OfflineNetwork) {
        val scenario = data.getJSONObject(kind.name.lowercase())
        val login = base.copy(url = base.url + scenario.getString("slug") + "/")
        val expected = if (kind == DavKind.Contact) login.copy(password = "updated") else login
        val initial = scenario.getString("title")
        val edited = scenario.getString("edited")
        val name = if (kind == DavKind.Contact) "Name" else "Titel"
        val file = OfflineDavStore.file(dav.context, account, kind)
        dav.launch(account, login, kind, expected = expected) { activity ->
            try {
                dav.foldersFromInbox()
                open(kind)
                dav.shown(hasText(login.url))
                dav.click("Kopie anlegen")
                dav.shown(hasText("Offline-Kopie anlegen?"))
                dav.click("Herunterladen")
                dav.shown(hasText("Keine offenen Änderungen"))
                dav.shown(hasText("Byte", substring = true))
                check(file.isFile && readLocal(activity, login, kind).resources.size == 1)
                network.disconnected = true
                val count = network.blocked.get()
                fill("Offline durchsuchen", "No such item")
                dav.shown(hasText("Keine Treffer"))
                fill("Offline durchsuchen", initial)
                dav.click(initial)
                dav.click("Offline bearbeiten")
                fill(name, edited)
                if (scenario.has("newNotes")) fill("Notizen", scenario.getString("newNotes"))
                dav.click("Auf Gerät speichern")
                dav.shown(hasText("Änderung vorgemerkt"))
                dav.click("Zur Übersicht")
                dav.shown(hasText("1 offene Änderung"))
                dav.shown(hasText("Kopie entfernen") and hasClickAction()).assertIsNotEnabled()
                val saved = readLocal(activity, login, kind)
                check(saved.changes.single().title == edited && saved.changes.single().mark == OfflineMark.Ready)
                check(network.blocked.get() == count && network.accepted.get() == 0)
                dav.marker("Offline changes saved")
                if (kind == DavKind.Task) lock(activity)
                dav.shown(hasText("1 offene Änderung"))
                dav.click("Neu abrufen")
                dav.shown(hasText("Abruf fehlgeschlagen.", substring = true))
                check(network.blocked.get() > count && readLocal(activity, login, kind).revision == saved.revision)
                if (kind == DavKind.Event) {
                    dav.editElsewhere(login, saved.resources.single(), mapOf("SUMMARY" to scenario.getString("remote")))
                }
                network.disconnected = false
                if (kind == DavKind.Contact) {
                    dav.click("DAV-Passwort ändern")
                    fill("Neues DAV-Passwort", expected.password)
                    dav.click("Prüfen und speichern")
                    dav.shown(hasText("1 offene Änderung"))
                    compose.waitUntil(120_000) { Dav.load(dav.context, account, kind) == expected }
                    check(readLocal(activity, expected, kind).revision == saved.revision)
                    network.loseReceipt = true
                }
                dav.click(edited)
                upload()
                when (kind) {
                    DavKind.Contact -> {
                        dav.shown(hasText("Bestätigung ausstehend"))
                        compose.onAllNodes(hasText("Übertragen") and hasClickAction()).assertCountEquals(0)
                        check(readLocal(activity, expected, kind).changes.single().mark == OfflineMark.Verify)
                        check(network.accepted.get() == 1)
                        dav.marker("Offline receipt missing")
                        dav.click("Zur Übersicht")
                        dav.click("Neu abrufen")
                    }
                    DavKind.Event -> {
                        dav.shown(hasText("Konflikt mit dem Server"))
                        dav.shown(hasText(scenario.getString("remote")))
                        dav.shown(hasText(edited))
                        compose.onAllNodes(hasText("Übertragen") and hasClickAction()).assertCountEquals(0)
                        check(network.accepted.get() == 0)
                        check(readLocal(activity, expected, kind).changes.single().mark == OfflineMark.Conflict)
                        dav.marker("Offline transfer paused")
                        dav.click("Verwerfen")
                        dav.click("Abbrechen")
                        dav.shown(hasText("Konflikt mit dem Server"))
                        dav.click("Verwerfen")
                        dav.click("Änderung verwerfen")
                    }
                    DavKind.Task -> {
                        dav.shown(hasText("Übertragung bestätigt."))
                        dav.click("Zur Übersicht")
                    }
                }
                dav.shown(hasText("Keine offenen Änderungen"))
                check(network.accepted.get() == if (kind == DavKind.Event) 0 else 1)
                val confirmed = readLocal(activity, expected, kind)
                check(confirmed.changes.isEmpty() && confirmed.resources.size == 1)
                dav.click("Kopie entfernen")
                dav.click("Abbrechen")
                check(file.exists())
                dav.click("Kopie entfernen")
                dav.click("Lokal entfernen")
                dav.shown(hasText("Kopie anlegen"))
                check(!file.exists() && Dav.load(dav.context, account, kind) == expected)
                if (kind == DavKind.Task) {
                    dav.click("Zurück")
                    file.writeBytes(ByteArray(64))
                    dav.click("Offline-Kopie")
                    dav.shown(hasText("Kopie nicht lesbar", substring = true))
                    dav.click("Beschädigte Kopie entfernen")
                    dav.click("Abbrechen")
                    check(file.exists())
                    dav.click("Beschädigte Kopie entfernen")
                    dav.click("Trotzdem entfernen")
                    dav.shown(hasText("Kopie anlegen"))
                    check(!file.exists())
                }
                dav.marker(when (kind) {
                    DavKind.Contact -> "Offline contact confirmed"
                    DavKind.Event -> "Offline conflict confirmed"
                    DavKind.Task -> "Offline task confirmed"
                })
            } finally {
                if (file.exists() && Vault.accounts(dav.context) == listOf(account)) {
                    Dav.remove(dav.context, account, kind != DavKind.Contact)
                }
            }
        }
    }

    private fun access(network: OfflineNetwork) {
        val kind = DavKind.Contact
        val scenario = data.getJSONObject("contact")
        val login = base.copy(url = base.url + scenario.getString("slug") + "/")
        val name = scenario.getString("title")
        val file = OfflineDavStore.file(dav.context, account, kind)
        dav.launch(account, login, kind) { activity ->
            try {
                dav.foldersFromInbox()
                open(kind)
                dav.click("Kopie anlegen")
                dav.click("Herunterladen")
                dav.shown(hasText("Keine offenen Änderungen"))
                val original = readLocal(activity, login, kind)
                dav.click("Zurück")
                dav.shown(hasText("Abrufen") and hasClickAction() and isEnabled())
                network.waiting { hold ->
                    dav.click("Abrufen")
                    compose.waitUntil(120_000) { hold.entered }
                    compose.onNodeWithText("Offline-Kopie").assertIsEnabled()
                    dav.click("Offline-Kopie")
                    dav.shown(hasText(name) and hasClickAction())
                    check(!hold.finished)
                    dav.marker("Local copy during live refresh")
                }
                dav.click("DAV-Passwort ändern")
                dav.shown(hasText("Neues DAV-Passwort") and hasSetTextAction()).performClick()
                fill("Neues DAV-Passwort", "refused")
                network.denyNext = true
                dav.click("Prüfen und speichern")
                compose.waitUntil(120_000) {
                    compose.onNode(hasText("Passwort konnte nicht bestätigt werden.", substring = true)).isDisplayed()
                }
                check(!network.denyNext && Dav.load(dav.context, account, kind) == login)
                dav.marker("Password error visible")
                fill("Neues DAV-Passwort", "waiting")
                network.waiting { hold ->
                    dav.click("Prüfen und speichern")
                    compose.waitUntil(120_000) { hold.entered }
                    lock(activity, kind)
                    dav.shown(hasText(name) and hasClickAction())
                    check(!hold.finished)
                    check(readLocal(activity, login, kind).revision == original.revision)
                }
                dav.click(name)
                dav.shown(hasText(scenario.getString("notes")))
                dav.click("Zur Übersicht")
                check(Dav.load(dav.context, account, kind) == login)
                check(readLocal(activity, login, kind).revision == original.revision)
                check(network.accepted.get() == 0)
                dav.click("Kopie entfernen")
                dav.click("Lokal entfernen")
                dav.shown(hasText("Kopie anlegen"))
                check(!file.exists())
                dav.marker("Local copy after interrupted password change")
            } finally {
                if (file.exists() && Vault.accounts(dav.context) == listOf(account)) {
                    Dav.remove(dav.context, account, false)
                }
            }
        }
    }

    private fun parallel(network: OfflineNetwork) {
        val contact = data.getJSONObject("contact")
        val task = data.getJSONObject("task")
        val login = base.copy(url = base.url + contact.getString("slug") + "/")
        val tasks = base.copy(url = base.url + task.getString("slug") + "/")
        dav.launch(account, login, DavKind.Contact) { activity ->
            try {
                Dav.save(dav.context, account, DavKind.Task, tasks)
                val grant = compose.runOnUiThread {
                    requireNotNull(ViewModelProvider(activity)[DavFileSession::class.java].access)
                }
                val book = OfflineDavBook(tasks.url, DavKind.Task)
                val store = OfflineDavStore(dav.context, account, DavKind.Task, tasks, grant::checkActive)
                val original = dav.client.offline(tasks, book, store, null, grant::checkActive).refresh(null)
                check(original.resources.size == 1)
                dav.foldersFromInbox()
                open(DavKind.Contact)
                dav.click("Kopie anlegen")
                dav.click("Herunterladen")
                dav.click(contact.getString("title"))
                dav.click("Offline bearbeiten")
                fill("Name", contact.getString("edited"))
                fill("Notizen", contact.getString("newNotes"))
                dav.click("Auf Gerät speichern")
                dav.shown(hasText("Änderung vorgemerkt"))
                dav.marker("Offline changes saved")
                network.waiting("PUT") { hold ->
                    upload()
                    compose.waitUntil(120_000) { hold.entered }
                    network.disconnected = true
                    lock(activity)
                    dav.click(task.getString("title"))
                    dav.shown(hasText("Offline bearbeiten") and hasClickAction()).assertIsEnabled()
                    dav.click("Offline bearbeiten")
                    fill("Titel", task.getString("edited"))
                    dav.click("Auf Gerät speichern")
                    dav.shown(hasText("Änderung vorgemerkt"))
                    val saved = readLocal(activity, tasks, DavKind.Task)
                    check(saved.revision != original.revision && saved.changes.single().title == task.getString("edited"))
                    check(saved.changes.single().mark == OfflineMark.Ready)
                    check(readLocal(activity, login, DavKind.Contact).changes.single().mark == OfflineMark.Verify)
                    check(network.accepted.get() == 1 && !hold.finished)
                    dav.marker("Task saved before contact receipt")
                }
                network.disconnected = false
                dav.click("Zur Übersicht")
                dav.click("Zurück")
                dav.click(DavKind.Contact.label)
                dav.click("Offline-Kopie")
                dav.click("Neu abrufen")
                dav.shown(hasText("Keine offenen Änderungen"))
                check(readLocal(activity, login, DavKind.Contact).changes.isEmpty())
                check(readLocal(activity, tasks, DavKind.Task).changes.single().mark == OfflineMark.Ready)
                check(network.accepted.get() == 1)
                dav.marker("Separate DAV transfers confirmed")
            } finally {
                if (Vault.accounts(dav.context) == listOf(account)) {
                    Dav.remove(dav.context, account, true)
                    OfflineDavStore.clear(dav.context, account, DavKind.Contact)
                }
            }
        }
    }

    private fun storage() {
        val context = dav.context
        check(Vault.accounts(context).isEmpty() && !Vault.monitoring(context))
        val peer = account.copy(email = "peer-${dav.run}@example.test")
        val users = listOf(account, peer)
        val kind = DavKind.Contact
        val row = data.getJSONObject("contact")
        val login = base.copy(url = base.url + row.getString("slug") + "/")
        val grant = DavAccess()
        val store = OfflineDavStore(context, account, kind, login, grant::checkActive)
        val other = OfflineDavStore(context, peer, kind, login, grant::checkActive)
        val book = OfflineDavBook(login.url, kind)
        val title = row.getString("title")
        val local = row.getString("edited")
        val path = login.url + row.getString("file")
        val document = DavDocument(newDav(kind, mapOf("FN" to title, "NOTE" to "Private ${dav.run}")), kind)
        val copy = book.refresh(null, listOf(DavResource(path, "\"one\"", document)), 100)
        val change = book.edit(copy, path, local, "Private ${dav.run}")
        val first = OfflineDavStore.file(context, account, kind)
        val second = OfflineDavStore.file(context, peer, kind)
        try {
            Vault.replace(context, users)
            users.forEach { Dav.save(context, it, kind, login) }
            check(first != second && first.parentFile == context.noBackupFilesDir)
            check(store.load() == null && other.load() == null)
            store.save(null, copy)
            val one = first.readBytes()
            check(store.load()?.revision == copy.revision)
            store.save(copy, change)
            val two = first.readBytes()
            check(!one.copyOf(12).contentEquals(two.copyOf(12)))
            val secrets = listOf(title, local, "Private", dav.run, row.getString("file"), path, account.email)
            check(secrets.none { it in first.name || it in two.toString(Charsets.ISO_8859_1) })
            check(store.load()?.changes?.single()?.title == local)
            assertThrows(IllegalStateException::class.java) { store.save(copy, book.refresh(copy, emptyList(), 101)) }
            assertThrows(IllegalStateException::class.java) { store.remove(change) }
            assertThrows(IllegalStateException::class.java) { Dav.remove(context, account, kind) }
            assertThrows(IllegalStateException::class.java) {
                Dav.save(context, account, kind, login.copy(user = "different"))
            }
            assertThrows(IllegalStateException::class.java) {
                Dav.replaceChoice(context, account, kind, login, login.copy(url = base.url + "different/"), grant::checkActive)
            }
            assertThrows(IllegalStateException::class.java) {
                Dav.save(context, account, kind, login.copy(password = "unverified"))
            }
            check(store.load()?.revision == change.revision)
            check(other.load() == null)
            second.writeBytes(two)
            val problem = assertThrows(OfflineDavDamage::class.java) { other.load() }
            assertThrows(OfflineDavDamage::class.java) { other.save(null, copy) }
            check(second.readBytes().contentEquals(two))
            second.writeBytes(two.clone().apply { this[lastIndex] = (this[lastIndex].toInt() xor 1).toByte() })
            assertThrows(IllegalStateException::class.java) { other.removeDamaged(problem) }
            val changed = assertThrows(OfflineDavDamage::class.java) { other.load() }
            other.removeDamaged(changed)
            check(!second.exists() && other.load() == null)
            java.io.RandomAccessFile(second, "rw").use { it.setLength(OfflineDavCodec.LIMIT.toLong() + 29) }
            val oversized = assertThrows(OfflineDavDamage::class.java) { other.load() }
            assertThrows(OfflineDavDamage::class.java) { other.save(null, copy) }
            java.io.RandomAccessFile(second, "rw").use {
                it.seek(it.length() - 1)
                it.write(1)
            }
            assertThrows(IllegalStateException::class.java) { other.removeDamaged(oversized) }
            check(second.exists())
            other.removeDamaged(assertThrows(OfflineDavDamage::class.java) { other.load() })
            check(!second.exists())
            other.save(null, copy)
            assertThrows(IllegalStateException::class.java) { other.removeDamaged(changed) }
            check(other.load()?.revision == copy.revision)
            grant.revoke()
            assertThrows(CancellationException::class.java) { store.load() }
            assertThrows(CancellationException::class.java) { store.save(change, book.discard(change, path)) }
            assertThrows(CancellationException::class.java) { other.remove(copy) }
            check(first.readBytes().contentEquals(two))
            val fresh = OfflineDavStore(context, account, kind, login, DavAccess()::checkActive)
            check(fresh.load()?.changes?.single()?.title == local)
            val cleared = book.discard(change, path)
            fresh.save(change, cleared)
            fresh.remove(cleared)
            check(fresh.load() == null && !first.exists())
            assertThrows(IllegalStateException::class.java) { fresh.save(cleared, change) }
            check(!first.exists() && second.exists())
            Dav.remove(context, peer, false)
            check(!second.exists() && Dav.load(context, peer, kind) == null)
            Dav.remove(context, account, kind)
            assertThrows(IllegalStateException::class.java) { fresh.save(null, copy) }
            check(!first.exists())
            dav.marker("Offline storage confirmed")
        } finally {
            if (Vault.accounts(context) == users) {
                users.forEach { Dav.remove(context, it, false) }
                Vault.replace(context, emptyList())
            }
        }
    }
}
