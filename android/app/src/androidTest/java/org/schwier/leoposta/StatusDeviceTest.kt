package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Base64
import java.util.UUID
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

internal fun ComposeTestRule.awaitAccountFolders(session: UiSession, account: Account, files: DavFileSession) {
    waitUntil(180_000) {
        runOnUiThread {
            session.account == account && session.page == Page.Folders && !session.busy &&
                !session.restoring && files.access != null
        }
    }
    waitForIdle()
}

class StatusDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var account: Account
    private lateinit var contract: JSONObject
    private val kind = DavKind.Contact

    @Test fun connectionChecksPreserveLocalAndRemoteChanges() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated account status runner", args.containsKey("statusRun"))
        dav = DeviceDav(compose, "status")
        dav.device.checkEmulator()
        val encoded = requireNotNull(args.getString("statusData"))
        require(encoded.length in 1..8192)
        contract = JSONObject(Base64.getUrlDecoder().decode(encoded).decodeToString())
        check(contract.getInt("version") == 1)
        val user = "status-${dav.run}"
        account = Account("$user@example.test", "pass", "localhost", "localhost", 19980, 19466)
        val login = DavLogin("https://localhost:19979/$user/contacts/", user, "pass")
        val cache = Offline(dav.context)
        try {
            dav.launch(account, login, kind, imap = true) { activity ->
                val models = ViewModelProvider(activity)
                val session = compose.runOnIdle { models[UiSession::class.java] }
                compose.waitUntil(180_000) {
                    compose.runOnUiThread {
                        session.account == account && session.page == Page.Inbox && !session.busy && !session.restoring
                    }
                }
                dav.shown(hasText("On device"))
                dav.shown(hasContentDescription("Konten und Ordner")).performClick()
                val files = compose.runOnIdle { models[DavFileSession::class.java] }
                openStatus(session, files)
                val grant = compose.runOnIdle { checkNotNull(files.access) }
                val copies = cache.copies(account, grant::checkActive)
                val store = OfflineDavStore(dav.context, account, kind, login, grant::checkActive)
                try {
                    exercise(copies, store, login)
                    dav.click("Zurück")
                    openStatus(session, files)
                    compose.onNodeWithText("Erneut prüfen").assertDoesNotExist()
                    compose.onNode(hasText("Posteingang · erreichbar", substring = true)).assertDoesNotExist()
                    requireEmptyOutbox(dav.context, account)
                } finally {
                    if (Vault.accounts(dav.context) == listOf(account)) {
                        OfflineDavStore.clear(dav.context, account, kind)
                    }
                }
            }
        } finally {
            if (Vault.accounts(dav.context).isEmpty()) cache.removeAccount(account)
        }
        assertTrue(Vault.accounts(dav.context).isEmpty())
        dav.marker("Verified account status")
    }

    private fun openStatus(session: UiSession, files: DavFileSession) {
        compose.awaitAccountFolders(session, account, files)
        val link = hasText("Kontostatus") and hasClickAction() and isEnabled()
        dav.shown(hasScrollToIndexAction()).performScrollToNode(link)
        dav.shown(link).performClick()
        dav.shown(hasText("Verbindung prüfen") and hasClickAction() and isEnabled())
    }

    private fun exercise(copies: MailCopyStore, store: OfflineDavStore, login: DavLogin) {
        val index = runBlocking {
            copies.replace(null, MailCopyScope(0, emptyList()), System.currentTimeMillis()) { sink ->
                val transfer = MailCopyTransfer(sink, {}) {}
                listOf(MailCopyImap.open(account, "INBOX").use { transfer.copy("INBOX", null, it) })
            }
        }
        val mail = contract.getJSONObject("mail")
        val messages = checkNotNull(copies.list("INBOX"))
        assertEquals(mail.getInt("listed"), messages.size)
        assertEquals(mail.getInt("available"), index.folders.single().available)
        val copy = edits(login)
        store.save(null, copy)
        val flags = OfflineFlags(dav.context)
        network("Disconnect account services", false)
        flags.opened(account, "INBOX", messages.single { it.subject == "On device" }.uid, true)
        flags.change(account, "INBOX", listOf(messages.single { it.subject == "Listing only" }.uid), InboxChange.Star)
        val queued = flags.file(account).readFully()
        val changes = OfflineDavStore.file(dav.context, account, kind).readBytes()
        fun unchanged() {
            assertArrayEquals(queued, flags.file(account).readFully())
            assertArrayEquals(changes, OfflineDavStore.file(dav.context, account, kind).readBytes())
            assertEquals(copy.revision, checkNotNull(store.load()).revision)
            assertEquals(index.generation, checkNotNull(copies.index()).generation)
        }
        dav.click("Verbindung prüfen")
        verifyStatus("nicht erreichbar")
        unchanged()
        network("Reconnect account services", true)
        dav.click("Erneut prüfen")
        verifyStatus("erreichbar")
        unchanged()
        assertThrows(IllegalStateException::class.java) { store.remove(copy) }
        unchanged()
        val book = OfflineDavBook(login.url, kind)
        val cleared = copy.changes.fold(copy) { current, edit -> book.discard(current, edit.path) }
        assertTrue(cleared.changes.isEmpty())
        store.save(copy, cleared)
        store.remove(cleared)
        assertFalse(OfflineDavStore.exists(dav.context, account, kind))
        copies.remove(index.generation)
    }

    private fun edits(login: DavLogin): OfflineDavCopy {
        val book = OfflineDavBook(login.url, kind)
        var copy = book.refresh(null, dav.client.list(login, kind), System.currentTimeMillis())
        val rows = copy.resources
        assertEquals(3, rows.size)
        rows.forEachIndexed { index, row -> copy = book.edit(copy, row.href, "Local $index", "") }
        copy = book.verifying(copy, rows[1].href)
        return book.checked(OfflineDavCopy(UUID.randomUUID(), copy.refreshedAt, rows, copy.changes.map {
            if (it.path == rows[2].href) it.withMark(OfflineMark.Conflict) else it
        }))
    }

    private fun verifyStatus(connection: String) {
        val checks = contract.getJSONArray("checks")
        assertEquals(3, checks.length())
        for (i in 0 until checks.length()) {
            val check = checks.getJSONObject(i)
            val label = check.getString("androidLabel")
            dav.shown(hasText("$label · $connection", substring = true))
            assertTrue(check.getBoolean("canRetry"))
        }
        val mail = contract.getJSONObject("mail")
        val amount = "${mail.getInt("available")} von ${mail.getInt("listed")}"
        dav.shown(hasText("Offline lesen · $amount Nachrichten mit Inhalt.", substring = true))
        val flags = "Lesestatus ${mail.getInt("readChanges")} · Markierungen ${mail.getInt("starChanges")}"
        dav.shown(hasText("Ausstehende Änderungen · $flags", substring = true))
        val book = contract.getJSONObject("addressBook")
        val edits = "offen ${book.getInt("edits")} · unbestätigt ${book.getInt("uncertain")} · Konflikte ${book.getInt("conflicts")}"
        dav.shown(hasText("Kontakte offline · $edits", substring = true))
        dav.shown(hasText("Erneut prüfen") and hasClickAction() and isEnabled())
    }

    private fun network(marker: String, connected: Boolean) =
        dav.transition(marker, connected, account.imapPort, account.smtpPort, 19979)
}
