package org.schwier.leoposta

import android.os.Looper
import android.view.KeyEvent
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Base64
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Response
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class ContactSuggestionsDeviceTest {
    @get:Rule val compose = deviceActivityRule()

    private class BookRead : EventListener() {
        val headers = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val cancelled = CountDownLatch(1)
        @Volatile var pause = false
        @Volatile var pending: Call? = null

        override fun responseHeadersEnd(call: Call, response: Response) {
            if (!pause || response.code != 207 || response.request.method != "REPORT") return
            pending = call
            headers.countDown()
            check(resume.await(120, TimeUnit.SECONDS))
        }

        override fun canceled(call: Call) {
            if (call === pending && Looper.myLooper() === Looper.getMainLooper()) cancelled.countDown()
        }
    }

    @OptIn(ExperimentalTestApi::class)
    @Test fun chooseRecipientsInTheActiveBookAndSendOnce() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated contact suggestion runner", args.containsKey("suggestRun"))
        val book = BookRead()
        val dav = DeviceDav(compose, "suggest", book)
        val run = dav.run
        val data = requireNotNull(args.getString("suggestData"))
        require(data.length in 1..8192)
        val contract = JSONObject(Base64.getUrlDecoder().decode(data).decodeToString())
        val account = Account("suggest-$run@example.test", "pass", "localhost", "localhost", 19975, 19465)
        val login = DavLogin("https://localhost:19974/suggest-$run/contacts/", "suggest-$run", "pass")
        val contact = contract.getJSONObject("contact")
        val addresses = contact.getJSONArray("addresses")
        val work = addresses.getString(0)
        val home = addresses.getString(1)
        val first = contract.getString("first")
        val copy = contract.getJSONObject("copy")
        val blind = contract.getJSONObject("blind")
        val literal = contract.getJSONObject("literal")
        val crowd = contract.getJSONObject("crowd")
        val members = crowd.getJSONArray("addresses")
        val limit = contract.getInt("limit")
        require(limit == 8 && members.length() == limit + 1)
        val team = List(members.length()) { members.getString(it) }
        val candidates = team + listOf(work, home, first, copy.getString("address"), blind.getString("address"),
            literal.getString("address"), literal.getString("similar"), contract.getString("unselected"))
        require(candidates.distinct().size == candidates.size)
        require(candidates.all { it.endsWith("-$run@example.test") && validRecipient(it) })
        dav.launch(account, login, DavKind.Contact, imap = true) { activity ->
            val store = DraftStore(dav.context)
            try {
                dav.shown(hasContentDescription("Aktualisieren") and isEnabled())
                dav.click("Schreiben")
                val delay = compose.onNode(isToggleable() and hasText("Versand 30 Sekunden zurückhalten"))
                delay.performScrollTo().assertIsOn().performClick().assertIsOff()
                fun field(label: String) = compose.onNode(hasText(label) and hasSetTextAction())
                fun type(label: String, text: String) {
                    val node = field(label).performScrollTo().performClick()
                    node.performTextReplacement(text)
                    node.performTextInputSelection(TextRange(text.length))
                    node.assertIsFocused()
                }
                fun exact(label: String, text: String) {
                    val node = field(label).fetchSemanticsNode()
                    assertEquals(text, node.config[SemanticsProperties.EditableText].text)
                }
                fun option(address: String) = hasText(address) and hasClickAction() and !hasSetTextAction()
                fun absent(address: String) = compose.onNode(option(address)).assertDoesNotExist()
                val query = first + "; " + contact.getString("query")
                type("An", query)
                dav.shown(option(work)).assertIsEnabled()
                dav.shown(option(home)).assertIsEnabled()
                absent(contract.getString("unselected"))
                exact("An", query)
                compose.pressMailKey(KeyEvent.KEYCODE_DPAD_DOWN)
                compose.pressMailKey(KeyEvent.KEYCODE_ESCAPE)
                absent(work)
                absent(home)
                compose.onNodeWithText("Entwurf verwerfen?").assertDoesNotExist()
                exact("An", query)
                field("An").performTextInputSelection(TextRange(query.length - 1))
                absent(work)
                field("An").performTextInputSelection(TextRange(query.length))
                dav.shown(option(home)).assertIsEnabled()
                field("An").performTextInputSelection(TextRange(query.length - 1, query.length))
                absent(work)
                absent(home)
                field("An").performTextInputSelection(TextRange(query.length))
                dav.shown(option(work)).assertIsEnabled()
                compose.pressMailKey(KeyEvent.KEYCODE_TAB)
                field("An").assertIsNotFocused()
                absent(work)
                absent(home)
                exact("An", query)
                type("Cc", copy.getString("query"))
                dav.shown(option(copy.getString("address"))).assertIsEnabled()
                exact("An", query)
                type("Cc", "")
                field("An").performScrollTo().performClick()
                field("An").performTextInputSelection(TextRange(query.length))
                dav.shown(option(home)).assertIsEnabled()
                field("Betreff").performScrollTo().performClick()
                absent(work)
                absent(home)
                exact("An", query)
                field("An").performScrollTo().performClick()
                field("An").performTextInputSelection(TextRange(query.length))
                dav.shown(option(home)).performClick()
                val to = "$first; $home"
                exact("An", to)
                type("Cc", copy.getString("query"))
                dav.shown(option(copy.getString("address"))).assertIsEnabled()
                compose.pressMailKey(KeyEvent.KEYCODE_DPAD_DOWN)
                compose.pressMailKey(KeyEvent.KEYCODE_ENTER)
                exact("Cc", copy.getString("address"))
                val manual = literal.getString("address")
                type("Bcc", manual)
                absent(literal.getString("similar"))
                compose.pressMailKey(KeyEvent.KEYCODE_ENTER)
                exact("Bcc", manual)
                field("Betreff").performScrollTo().performClick()
                exact("Bcc", manual)
                val previous = team.take(limit).joinToString(", ") + ", "
                type("Bcc", previous + crowd.getString("query"))
                dav.shown(option(team.last())).assertIsEnabled()
                team.take(limit).forEach { absent(it) }
                exact("Bcc", previous + crowd.getString("query"))
                type("Bcc", blind.getString("query"))
                dav.click(blind.getString("address"))
                type("Betreff", "Recipient choices $run")
                type("Nachricht", "One explicit delivery $run")
                exact("An", to)
                exact("Cc", copy.getString("address"))
                exact("Bcc", blind.getString("address"))
                delay.performScrollTo().assertIsOff()
                requireEmptyOutbox(dav.context, account)
                val send = compose.onNodeWithText("Senden").assertIsDisplayed().assertIsEnabled()
                send.performSemanticsAction(SemanticsActions.OnClick) { click ->
                    val current = ViewModelProvider(activity)[UiSession::class.java]
                    check(current.account == account && current.page == Page.Write)
                    check(!current.sending && !current.busy && !current.uncertain && !current.restoring)
                    check(!current.delaySend)
                    check(click())
                    check(current.sending)
                    dav.marker("Verified explicit choices")
                }
                compose.waitUntil(180_000) { compose.onNodeWithText("Nachricht gesendet").isDisplayed() }
                compose.onNodeWithText("Schreiben").assertIsDisplayed()
                requireEmptyOutbox(dav.context, account)
                check(store.read(account) == null)
                dav.shown(hasContentDescription("Aktualisieren") and isEnabled())
                book.pause = true
                try {
                    dav.click("Schreiben")
                    compose.waitUntil(120_000) { book.headers.count == 0L }
                    val call = requireNotNull(book.pending)
                    assertFalse(call.isCanceled())
                    check(compose.runOnUiThread { activity.moveTaskToBack(true) })
                    compose.waitUntil(120_000) {
                        compose.runOnUiThread {
                            activity.lifecycle.currentState == Lifecycle.State.CREATED &&
                                ViewModelProvider(activity)[ContactEditSession::class.java].access == null
                        }
                    }
                    assertTrue(call.isCanceled())
                    assertEquals(0L, book.cancelled.count)
                } finally {
                    book.resume.countDown()
                }
            } finally {
                store.delete(account)
            }
        }
        check(Vault.accounts(dav.context).isEmpty())
        dav.marker("Verified contact suggestions")
    }
}
