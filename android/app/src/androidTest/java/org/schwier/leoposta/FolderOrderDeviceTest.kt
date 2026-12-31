package org.schwier.leoposta

import android.content.Intent
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Base64
import javax.net.ssl.SSLContext
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class FolderOrderDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var session: UiSession
    private lateinit var account: Account
    private lateinit var prefix: String
    private lateinit var subjects: List<String>
    private lateinit var identities: Map<String, Long>
    private val older = "Ältere Nachrichten laden"
    private val newer = "Neuere Nachrichten laden"

    @Test fun folderOrderOnTheUnlockedActivity() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated folder order runner", args.containsKey("orderRun"))
        val mode = requireNotNull(args.getString("orderMode"))
        require(mode in setOf("pages", "cache"))
        val dav = DeviceDav(compose, "order")
        dav.device.checkEmulator()
        val data = requireNotNull(args.getString("orderData"))
        require(data.length in 1..8192)
        val contract = JSONObject(Base64.getUrlDecoder().decode(data).decodeToString())
        val count = contract.getInt("count")
        val step = contract.getInt("pageStep")
        require(count == 125 && step == 100)
        prefix = contract.getString("subject")
        subjects = List(count) { prefix + (it + 1) }
        require(subjects.first() == prefix + contract.getInt("oldest"))
        require(subjects.last() == prefix + contract.getInt("newest"))
        val validity = contract.getString("validity").toLong()
        val uids = contract.getJSONArray("uids")
        require(uids.length() == count)
        identities = subjects.mapIndexed { i, subject -> subject to Mail.identity(validity, uids.getLong(i)) }.toMap()
        require(identities.values.toSet().size == count)
        account = Account("order-${dav.run}@example.test", "pass", "localhost", "localhost", 19977, 1)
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
            val oldest = "Älteste zuerst"
            val newest = "Neueste zuerst"
            ready(step, subjects.reversed())
            visible(subjects.reversed().take(step), 0)
            if (mode == "cache") {
                val arriving = prefix + (count + 1)
                val latest = Mail.identity(validity, contract.getLong("next"))
                require(latest !in identities.values)
                identities = identities + (arriving to latest)
                cachedOrder(dav, step, oldest, newest, arriving)
                inst.runOnMainSync { activity.finish() }
                compose.waitUntil(120_000) { compose.runOnUiThread { activity.isDestroyed } }
                dav.context.startActivity(Intent(dav.context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                dav.device.confirmPin(dav.ui, dav.pin, account.email)
                val reopened = monitor.lastActivity as MainActivity
                check(reopened !== activity)
                val previous = session
                session = compose.runOnIdle { ViewModelProvider(reopened)[UiSession::class.java] }
                check(session !== previous)
                dav.shown(hasText("Offline · gespeicherte Ansicht"))
                val expected = (subjects + arriving).reversed().take(step)
                ready(step, expected)
                visible(expected, 0)
                check(compose.runOnIdle { session.letters.single { it.uid == latest }.let { !it.read && !it.starred } })
                dav.marker("Verified cached launch")
            } else {
                compose.onNodeWithContentDescription(oldest).assertIsEnabled().performClick()
                page(subjects, step, newer, older, newest)
                compose.onNodeWithContentDescription(newest).assertIsEnabled().performClick()
                page(subjects.reversed(), step, older, newer, oldest)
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
                    Offline(dav.context).removeAccount(account)
                }
            }
        }
        check(Vault.accounts(dav.context).isEmpty())
        dav.marker(if (mode == "cache") "Verified offline folder order" else "Verified folder order")
    }

    private fun ready(count: Int, expected: List<String>) {
        compose.waitUntil(180_000) {
            compose.runOnUiThread {
                session.account == account && session.page == Page.Inbox && session.folder == "INBOX" &&
                    !session.busy && !session.restoring && session.letters.size == count
            }
        }
        compose.waitForIdle()
        val letters = compose.runOnIdle { session.letters.toList() }
        assertEquals(count, letters.map { it.uid }.distinct().size)
        assertEquals(expected.take(count).associateWith { identities.getValue(it) }, letters.associate { it.subject to it.uid })
    }

    private fun visible(expected: List<String>, index: Int): Int {
        val nodes = compose.onAllNodes(hasText(prefix, substring = true)).fetchSemanticsNodes()
        check(nodes.size in 1 until expected.size)
        val shown = nodes.filter { !it.boundsInRoot.isEmpty }.sortedBy { it.boundsInRoot.top }.map { node ->
            node.config[SemanticsProperties.Text].single { it.text.startsWith(prefix) }.text
        }
        check(shown.isNotEmpty())
        val first = expected.indexOf(shown.first())
        check(first >= 0 && index in first until first + shown.size)
        assertEquals(expected.subList(first, first + shown.size), shown)
        return first + shown.size
    }

    private fun connection(dav: DeviceDav, signal: String, connected: Boolean) {
        dav.marker(signal)
        compose.waitUntil(60_000) {
            try {
                java.net.Socket().use { it.connect(java.net.InetSocketAddress("127.0.0.1", account.imapPort), 1000) }
                connected
            } catch (_: java.net.ConnectException) {
                !connected
            }
        }
    }

    private fun cachedOrder(dav: DeviceDav, step: Int, oldest: String, newest: String, arriving: String) {
        val descending = subjects.reversed().take(step)
        val ascending = subjects.take(step)
        val target = prefix + 60
        val list = compose.onNode(hasScrollToIndexAction())
        fun flagged(): Boolean = compose.runOnIdle {
            session.letters.single { it.uid == identities.getValue(target) }.starred
        }
        fun bottom(expected: List<String>) {
            list.performScrollToIndex(step - 1)
            visible(expected, step - 1)
            compose.onNodeWithText(older).performScrollTo().assertIsDisplayed().assertIsEnabled()
            compose.onNodeWithText(newer).assertDoesNotExist()
            compose.onNodeWithContentDescription(oldest).assertIsEnabled()
        }
        check(!flagged())
        connection(dav, "Disconnect order IMAP", false)
        bottom(descending)
        compose.onNodeWithText(older).performClick()
        dav.shown(hasText("Diese Seite ist offline nicht vollständig verfügbar. Bitte Verbindung herstellen."))
        ready(step, descending)
        bottom(descending)
        check(!flagged())
        connection(dav, "Reconnect order IMAP", true)
        compose.onNodeWithContentDescription(oldest).assertIsEnabled().performClick()
        ready(step, ascending)
        visible(ascending, 0)
        compose.onNodeWithContentDescription(newest).assertIsEnabled()
        check(flagged())
        check(compose.runOnIdle { !session.feedback.contains("Offline") })
        connection(dav, "Disconnect order again", false)
        compose.onNodeWithContentDescription(newest).assertIsEnabled().performClick()
        dav.shown(hasText("Offline · gespeicherte Ansicht"))
        val current = (subjects + arriving).reversed().take(step)
        ready(step, current)
        visible(current, 0)
        check(flagged())
        val index = current.indexOf(target)
        list.performScrollToIndex(index)
        visible(current, index)
        compose.onNode(hasContentDescription("Markierung entfernen") and hasAnyAncestor(hasText(target))).assertIsDisplayed()
        bottom(current)
    }

    private fun page(expected: List<String>, step: Int, more: String, wrong: String, toggle: String) {
        ready(step, expected)
        compose.onNodeWithContentDescription(toggle).assertIsEnabled()
        val list = compose.onNode(hasScrollToIndexAction())
        val initial = expected.take(step)
        visible(initial, 0)
        list.performScrollToIndex(step - 1)
        visible(initial, step - 1)
        compose.onNodeWithText(wrong).assertDoesNotExist()
        compose.onNodeWithText(more).performScrollTo().assertIsEnabled().performClick()
        ready(expected.size, expected)
        var index = 0
        while (index < expected.size) {
            list.performScrollToIndex(index)
            index = visible(expected, index)
        }
        compose.onNodeWithText(older).assertDoesNotExist()
        compose.onNodeWithText(newer).assertDoesNotExist()
    }
}
