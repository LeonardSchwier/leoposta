package org.schwier.leoposta

import android.content.Intent
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.time.Instant
import java.time.ZoneOffset
import java.util.Base64
import java.util.concurrent.CancellationException
import javax.net.ssl.SSLContext
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class CopiesDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var account: Account
    private lateinit var session: UiSession
    private lateinit var archive: String
    private val cache get() = Offline(dav.context)
    private val store get() = cache.copies(account)

    @Test fun selectedMailOnTheUnlockedActivity() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated mail copy runner", args.containsKey("copiesRun"))
        dav = DeviceDav(compose, "copies")
        dav.device.checkEmulator()
        val phase = requireNotNull(args.getString("copiesPhase"))
        val contract = requireNotNull(args.getString("copiesWindows"))
        require(contract.length in 1..8192)
        archive = requireNotNull(args.getString("copiesArchive"))
        require(archive in setOf("Archive", "INBOX.Archive"))
        account = Account("copies-${dav.run}@example.test", "pass", "localhost", "localhost", 19981, 1)
        val inst = InstrumentationRegistry.getInstrumentation()
        check(Vault.accounts(dav.context).isEmpty())
        val old = SSLContext.getDefault()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            SSLContext.setDefault(dav.tls)
            Vault.replace(dav.context, listOf(account))
            dav.context.startActivity(Intent(dav.context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            dav.device.confirmPin(dav.ui, dav.pin, account.email)
            val activity = monitor.lastActivity as MainActivity
            session = compose.runOnIdle { ViewModelProvider(activity)[UiSession::class.java] }
            openCopies()
            dav.shown(hasText("3 Monate") and isSelected())
            folder("Posteingang").assertIsOn().assertIsNotEnabled()
            when (phase) {
                "windows" -> windows(JSONObject(Base64.getUrlDecoder().decode(contract).decodeToString()))
                "reading" -> reading()
                "flags" -> flags()
                "controls" -> controls(activity)
                else -> error("Unknown mail copy test")
            }
            check(Vault.accounts(dav.context) == listOf(account))
            requireEmptyOutbox(dav.context, account)
        } finally {
            SSLContext.setDefault(old)
            try {
                inst.runOnMainSync { monitor.lastActivity?.finish() }
                inst.removeMonitor(monitor)
            } finally {
                if (Vault.accounts(dav.context) == listOf(account)) {
                    OfflineFlags(dav.context).remove(account)
                    Vault.replace(dav.context, emptyList())
                    cache.removeAccount(account)
                }
            }
        }
        check(Vault.accounts(dav.context).isEmpty())
        dav.marker("Verified mail copy $phase")
    }

    private fun ready(page: Page) {
        compose.waitUntil(180_000) {
            compose.runOnUiThread {
                session.account == account && session.page == page && !session.busy && !session.restoring
            }
        }
        compose.waitForIdle()
    }

    private fun inList(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(matcher)
        return dav.shown(matcher)
    }

    private fun openCopies() {
        ready(Page.Inbox)
        dav.shown(hasContentDescription("Konten und Ordner")).performClick()
        ready(Page.Folders)
        settings()
        dav.shown(hasText("Jetzt kopieren") and isEnabled())
    }

    private fun settings() {
        inList(hasText("Offline lesen") and hasClickAction() and isEnabled()).performClick()
        dav.shown(hasText(account.email))
    }

    private fun folder(name: String) = inList(hasText(name) and isToggleable())

    private fun start(replace: Boolean) {
        inList(hasText("Jetzt kopieren") and hasClickAction() and isEnabled()).performClick()
        dav.shown(hasText(if (replace) "Offline-Kopie ersetzen?" else "Offline-Kopie anlegen?"))
        dav.click(if (replace) "Ersetzen" else "Anlegen")
    }

    private fun finish(listed: Int, available: Int = listed): MailCopyIndex {
        dav.shown(hasText("Kopie gespeichert."))
        val noun = if (listed == 1) "Nachricht" else "Nachrichten"
        inList(hasText("$available von $listed $noun offline"))
        val index = checkNotNull(store.index())
        check(index.folders.sumOf { it.listed } == listed)
        check(index.folders.sumOf { it.available } == available)
        check(index.folders.all { it.bytes > 0 && !it.truncated })
        return index
    }

    private fun disconnect() = connection("Disconnect copies IMAP", false)

    private fun connection(marker: String, connected: Boolean) =
        dav.transition(marker, connected, account.imapPort)

    private fun leave() {
        dav.click("Zurück")
        ready(Page.Folders)
    }

    private fun windows(example: JSONObject) {
        val contract = example.getJSONArray("windows")
        val totals = example.getJSONObject("totals")
        check(contract.length() == 5)
        var previous: MailCopyIndex? = null
        for (i in 0 until contract.length()) {
            val window = contract.getJSONObject(i)
            val include = window.getBoolean("archive")
            val months = window.getInt("months")
            inList(hasText(if (months == 0) "Alle" else "$months Monate") and hasClickAction()).performClick()
            val toggle = folder(archive)
            if ((previous?.scope?.folders?.contains(archive) == true) != include) toggle.performClick()
            if (i == 1) {
                inList(hasText("Jetzt kopieren") and hasClickAction()).performClick()
                dav.shown(hasText("Offline-Kopie ersetzen?"))
                dav.click("Abbrechen")
                check(store.index()?.generation == previous?.generation)
            }
            val requested = System.currentTimeMillis()
            start(previous != null)
            dav.shown(hasText("Kopie gespeichert."))
            val created = checkNotNull(store.index()).created
            check(created in requested..System.currentTimeMillis())
            val day = Instant.ofEpochMilli(created).atZone(ZoneOffset.UTC).toLocalDate()
            val count = totals.getJSONArray(day.toString()).getInt(i)
            val index = finish(count)
            check(index.created == created && index.generation != previous?.generation && index.months == months)
            check(index.scope.folders == if (include) listOf("INBOX", archive) else listOf("INBOX"))
            val expected = listOf("On the quarter boundary", "Before the quarter", "On the year boundary", "Previous winter")
            val inbox = checkNotNull(store.list("INBOX"))
            check(inbox.map { it.subject }.toSet() == expected.take(if (include) count - 1 else count).toSet())
            check(inbox.none { it.read })
            val saved = checkNotNull(store.list(archive))
            if (include) check(saved.single().subject == "Archived today") else check(saved.isEmpty())
            dav.marker("Window $i day $day")
            dav.marker("Verified window $i count $count")
            previous = index
        }
        disconnect()
        leave()
        check(compose.runOnIdle { session.folders } == listOf("INBOX", archive))
        inList(hasText(archive) and hasClickAction()).performClick()
        ready(Page.Inbox)
        dav.shown(hasText("Offline · gespeicherte Ansicht"))
        dav.click("Archived today")
        ready(Page.Reader)
        dav.shown(hasText("Stored text for Archived today", substring = true))
        check(OfflineFlags(dav.context).status(account, archive).isNotEmpty())
    }

    private fun flags() {
        start(false)
        val index = finish(1)
        val original = checkNotNull(store.list("INBOX")).single()
        check(!original.read && !original.starred)
        disconnect()
        leave()
        inList(hasText("Posteingang") and hasClickAction()).performClick()
        ready(Page.Inbox)
        dav.shown(hasText("Offline · gespeicherte Ansicht"))
        dav.click("Offline status")
        ready(Page.Reader)
        dav.shown(hasText("Status saved for the next disconnection", substring = true))
        dav.shown(hasContentDescription("Markieren") and isEnabled()).performClick()
        ready(Page.Reader)
        dav.shown(hasContentDescription("Markierung entfernen"))
        val queue = OfflineFlags(dav.context)
        check(queue.status(account, "INBOX").isNotEmpty())
        dav.shown(hasContentDescription("Zurück") and hasClickAction()).performClick()
        ready(Page.Inbox)
        fun checkFlags() {
            val row = compose.runOnIdle { session.letters.single() }
            check(row.uid == original.uid && row.read && row.starred)
        }
        checkFlags()
        connection("Reconnect copies IMAP", true)
        fun refresh() {
            dav.shown(hasContentDescription("Aktualisieren") and isEnabled()).performClick()
            ready(Page.Inbox)
            checkFlags()
            check(queue.status(account, "INBOX").isEmpty())
        }
        repeat(2) {
            refresh()
            check(compose.runOnIdle { !session.feedback.contains("Offline") })
        }
        connection("Disconnect copies again", false)
        refresh()
        dav.shown(hasText("Offline · gespeicherte Ansicht"))
        check(store.index()?.generation == index.generation)
        check(store.list("INBOX")?.single() == original)
    }

    private fun reading() {
        start(false)
        val old = finish(2, 1)
        inList(hasText("1 Nachricht nur als Listeneintrag"))
        disconnect()
        start(true)
        dav.shown(hasText("Kopie nicht geändert.", substring = true))
        check(store.index()?.generation == old.generation)
        leave()
        inList(hasText("Posteingang") and hasClickAction()).performClick()
        ready(Page.Inbox)
        dav.shown(hasText("Offline · gespeicherte Ansicht"))
        dav.click("Oversized mail")
        ready(Page.Reader)
        dav.shown(hasText("Nachricht nicht offline verfügbar. Bitte Verbindung herstellen."))
        check(compose.runOnIdle { session.parsed == null && session.selected?.read == false })
        check(OfflineFlags(dav.context).status(account, "INBOX").isEmpty())
        dav.shown(hasContentDescription("Zurück") and hasClickAction()).performClick()
        ready(Page.Inbox)
        dav.click("Offline attachment")
        ready(Page.Reader)
        dav.shown(hasText("Text from the saved copy.", substring = true))
        dav.shown(hasContentDescription("Kopfzeilen anzeigen")).performClick()
        dav.shown(hasText("X-Fixture: header only", substring = true))
        dav.click("Schließen")
        dav.click("Anhänge anzeigen")
        dav.shown(hasText("offline.bin") and hasClickAction())
        assertArrayEquals(byteArrayOf(0, 1, 2, -1, -128), compose.runOnIdle { session.parsed!!.files.single().bytes })
        dav.shown(hasContentDescription("Zurück") and hasClickAction()).performClick()
        openCopies()
        dav.shown(hasText("3 Monate") and isSelected())
        inList(hasText("Kopie entfernen") and hasClickAction()).performClick()
        dav.click("Abbrechen")
        check(store.index()?.generation == old.generation)
        inList(hasText("Kopie entfernen") and hasClickAction()).performClick()
        dav.click("Vom Gerät entfernen")
        dav.shown(hasText("Kopie vom Gerät entfernt."))
        check(store.index() == null)
        check(OfflineFlags(dav.context).status(account, "INBOX").isNotEmpty())
        leave()
        check(compose.runOnIdle {
            session.letters.isEmpty() && session.selected == null && session.parsed == null &&
                session.content.isEmpty() && session.headerText == null && session.attachments == null
        })
        dav.shown(hasContentDescription("Zurück") and hasClickAction()).performClick()
        ready(Page.Inbox)
        compose.onNodeWithText("Offline attachment").assertDoesNotExist()
        compose.onNodeWithText("Oversized mail").assertDoesNotExist()
    }

    private fun controls(activity: MainActivity) {
        start(false)
        val first = finish(0)
        inList(hasText("Alle") and hasClickAction()).performClick()
        start(true)
        dav.click("Pause")
        dav.shown(hasText("Fortsetzen") and isEnabled())
        dav.click("Stoppen")
        dav.shown(hasText("Kopie gestoppt."))
        check(store.index()?.generation == first.generation)
        inList(hasText("Alle") and hasClickAction()).performClick()
        start(true)
        dav.click("Pause")
        dav.shown(hasText("Fortsetzen") and isEnabled())
        val files = compose.runOnUiThread { ViewModelProvider(activity)[DavFileSession::class.java] }
        val original = compose.runOnUiThread { requireNotNull(files.access) }
        check(compose.runOnUiThread { activity.moveTaskToBack(true) })
        compose.waitUntil(120_000) {
            compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED && files.access == null }
        }
        assertThrows(CancellationException::class.java) { original.checkActive() }
        check(compose.runOnUiThread {
            session.page == Page.Inbox && session.folders == listOf("INBOX") &&
                session.letters.isEmpty() && session.selected == null && session.parsed == null &&
                session.headerText == null && session.content.isEmpty() && session.attachments == null
        })
        dav.marker("Interrupted mail copy on lock")
        dav.context.startActivity(Intent(dav.context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        dav.device.confirmPin(dav.ui, dav.pin, account.email)
        check(compose.runOnUiThread { files.access != null && files.access !== original })
        check(store.index()?.generation == first.generation)
        openCopies()
        inList(hasText("Alle") and hasClickAction()).performClick()
        start(true)
        dav.click("Pause")
        dav.click("Fortsetzen")
        val current = finish(32)
        check(current.generation != first.generation && current.months == 0)
        leave()
        val source = MailCopyRecords(dav.context.noBackupFilesDir, account, {}, { it.usableSpace }).current
        val healthy = source.readBytes()
        try {
            source.writeBytes(healthy.copyOf(8))
            settings()
            dav.shown(hasText("Die Offline-Kopie ist nicht lesbar."))
            inList(hasText("Beschädigte Kopie entfernen") and hasClickAction()).performClick()
            dav.click("Weiter")
            dav.click("Abbrechen")
            check(source.readBytes().contentEquals(healthy.copyOf(8)))
            inList(hasText("Beschädigte Kopie entfernen") and hasClickAction()).performClick()
            dav.click("Weiter")
            dav.click("Vom Gerät entfernen")
            dav.shown(hasText("Kopie vom Gerät entfernt."))
            check(store.index() == null)
        } finally {
            if (source.exists() && source.readBytes().contentEquals(healthy.copyOf(8))) source.writeBytes(healthy)
        }
    }
}
