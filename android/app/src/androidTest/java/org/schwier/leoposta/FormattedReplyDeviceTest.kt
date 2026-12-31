package org.schwier.leoposta

import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Base64
import javax.net.ssl.SSLContext
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class FormattedReplyDeviceTest {
    @get:Rule val compose = deviceActivityRule()

    @OptIn(ExperimentalTestApi::class)
    @Test fun editAndDeliverOneFormattedReply() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated formatted reply runner", args.containsKey("richReplyRun"))
        val run = requireNotNull(args.getString("richReplyRun"))
        require(run.matches(Regex("[a-f0-9]{16}")))
        val pin = requireNotNull(args.getString("richReplyPin"))
        require(pin.matches(Regex("[0-9]{6}")))
        val data = requireNotNull(args.getString("richReplyData"))
        require(data.length in 1..8192)
        val contract = JSONObject(Base64.getUrlDecoder().decode(data).decodeToString())
        val original = contract.getJSONObject("original")
        val answer = contract.getString("answer")
        val subject = "Formatted original $run"
        val account = Account("reply-$run@example.test", "pass", "localhost", "localhost", 19973, 19464)
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val device = DeviceCredential(compose)
        device.checkEmulator()
        check(Vault.accounts(context).isEmpty())
        val store = DraftStore(context)
        check(store.read(account) == null)
        requireEmptyOutbox(context, account)
        val previous = SSLContext.getDefault()
        val monitor = instrumentation.addMonitor(MainActivity::class.java.name, null, false)
        fun marker(value: String) {
            instrumentation.sendStatus(0, Bundle().apply {
                putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$value $run\n")
            })
        }
        try {
            SSLContext.setDefault(device.loopback(requireNotNull(args.getString("richReplyCert"))))
            Vault.replace(context, listOf(account))
            context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            device.confirmPin(instrumentation.uiAutomation, pin, account.email)
            val activity = monitor.lastActivity as MainActivity
            val session = compose.runOnIdle { ViewModelProvider(activity)[UiSession::class.java] }
            fun shown(matcher: SemanticsMatcher): SemanticsNodeInteraction {
                compose.waitUntil(180_000) {
                    compose.onAllNodes(matcher).fetchSemanticsNodes(atLeastOneRootRequired = false).size == 1
                }
                val node = compose.onNode(matcher)
                if (!node.isDisplayed()) node.performScrollTo()
                return node.assertIsDisplayed()
            }
            shown(hasText(subject) and hasClickAction()).performClick()
            shown(hasText("Antworten") and hasClickAction() and isEnabled()).performClick()
            val delay = compose.onNode(isToggleable() and hasText("Versand 30 Sekunden zurückhalten"))
            delay.performScrollTo().assertIsOn().performClick().assertIsOff()
            val body = compose.onNode(hasSetTextAction() and hasText("Nachricht"))
            fun content() = body.fetchSemanticsNode().config[SemanticsProperties.EditableText].text
            fun select(start: Int, end: Int) {
                body.performScrollTo().performClick()
                body.performTextInputSelection(TextRange(start, end))
                assertEquals(TextRange(start, end), body.fetchSemanticsNode().config[SemanticsProperties.TextSelectionRange])
            }
            val plain = content()
            check(plain.startsWith("\n\n") && plain.contains(contract.getString("sender")))
            check(plain.lineSequence().any { it == "> " + original.getString("plain") })
            check(!plain.contains(original.getString("url")) && !plain.contains("**"))
            check(compose.runOnIdle { !session.richText && !session.delaySend })
            val option = "Formatiertes Zitat verwenden"
            shown(hasText(option) and hasClickAction() and isEnabled()).performClick()
            compose.waitUntil(180_000) { compose.runOnUiThread { session.richText && session.body != plain } }
            compose.onNodeWithText(option).assertDoesNotExist()
            val quote = content()
            check(quote.startsWith("\n\n") && quote.contains(contract.getString("sender")))
            check(quote.contains("**" + original.getString("bold") + "**"))
            check(quote.contains("[" + original.getString("link") + "](" + original.getString("url") + ")"))
            val items = original.getJSONArray("items")
            for (i in 0 until items.length()) check(quote.lines().contains("> - " + items.getString(i)))
            check(quote.lines().contains(">> " + original.getString("nested")))
            check(!quote.contains(original.getString("excluded")) && !quote.contains("<img", ignoreCase = true))
            select(0, 0)
            body.performTextInput(answer)
            assertEquals(answer + quote, content())
            select(0, answer.length)
            shown(hasContentDescription("Fett") and isEnabled()).performClick()
            val bold = "**$answer**"
            assertEquals(bold + quote, content())
            select(0, bold.length)
            shown(hasContentDescription("Formatierung entfernen") and isEnabled()).performClick()
            assertEquals(answer + quote, content())
            delay.performScrollTo().assertIsOff()
            check(compose.runOnIdle {
                session.body == answer + quote && session.richText && session.to == "author-$run@example.test" &&
                    session.cc.isEmpty() && session.bcc.isEmpty() && session.subject == "Re: $subject"
            })
            requireEmptyOutbox(context, account)
            val send = compose.onNodeWithText("Senden").assertIsDisplayed().assertIsEnabled()
            send.performSemanticsAction(SemanticsActions.OnClick) { click ->
                val current = ViewModelProvider(activity)[UiSession::class.java]
                check(current.account == account && current.page == Page.Write)
                check(!current.sending && !current.busy && !current.uncertain && !current.restoring)
                check(!current.delaySend)
                check(click())
                check(current.sending)
                marker("Verified formatted reply click")
            }
            compose.waitUntil(180_000) { compose.onNodeWithText("Nachricht gesendet").isDisplayed() }
            compose.onNodeWithText("Schreiben").assertIsDisplayed()
            requireEmptyOutbox(context, account)
            check(store.read(account) == null)
            check(Vault.accounts(context) == listOf(account))
        } finally {
            SSLContext.setDefault(previous)
            try {
                instrumentation.runOnMainSync { monitor.lastActivity?.finish() }
                instrumentation.removeMonitor(monitor)
            } finally {
                device.checkEmulator()
                if (Vault.accounts(context) == listOf(account)) {
                    Outbox.remove(context, account)
                    store.delete(account)
                    Offline(context).remove(account)
                    OfflineFlags(context).remove(account)
                    Vault.replace(context, emptyList())
                }
            }
        }
        check(Vault.accounts(context).isEmpty())
        marker("Verified formatted reply")
    }
}
