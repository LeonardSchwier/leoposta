package org.schwier.leoposta

import android.app.Instrumentation
import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.compose.ui.test.*
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Base64
import java.util.Date
import java.util.Properties
import javax.mail.Flags
import javax.mail.Folder
import javax.mail.Message
import javax.mail.Session
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage
import javax.net.ssl.SSLContext
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class InboxRulesTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var account: Account
    private lateinit var session: UiSession
    private lateinit var run: String

    @Test fun inboxActionsAfterTheBaseline() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated rules runner", args.containsKey("ruleRun"))
        run = requireNotNull(args.getString("ruleRun"))
        val pin = requireNotNull(args.getString("rulePin"))
        val target = requireNotNull(args.getString("ruleTarget"))
        require(run.matches(Regex("[a-f0-9]{16}")) && pin.matches(Regex("[0-9]{6}")))
        val data = requireNotNull(args.getString("ruleData"))
        require(data.length in 1..16_384)
        val example = JSONObject(Base64.getUrlDecoder().decode(data).decodeToString(throwOnInvalidSequence = true))
        check(example.getInt("version") == 1 && target in setOf("Receipts", "INBOX.Receipts"))
        val inst = InstrumentationRegistry.getInstrumentation()
        val c = inst.targetContext
        val device = DeviceCredential(compose)
        device.checkEmulator()
        check(Vault.accounts(c).isEmpty())
        account = Account("rules-$run@example.test", "pass", "localhost", "localhost", 19987, 1)
        val original = SSLContext.getDefault()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            SSLContext.setDefault(device.loopback(requireNotNull(args.getString("ruleCert"))))
            Vault.replace(c, listOf(account))
            val initial = Mail.list(account, "INBOX").single()
            check(initial.subject == example.getJSONObject("before").getString("subject") && !initial.read)
            c.startActivity(Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            device.confirmPin(inst.uiAutomation, pin, account.email)
            session = compose.runOnIdle { ViewModelProvider(monitor.lastActivity as MainActivity)[UiSession::class.java] }
            ready(Page.Inbox)
            openRules(target)
            click("Ab jetzt anwenden")
            click("Abbrechen")
            check(MailRules.load(c, account) == RuleState())
            click("Ab jetzt anwenden")
            click("Bestätigen")
            shown(hasText("Ausgangspunkt gespeichert."))
            val baseline = MailRules.load(c, account)
            check(baseline.cursor?.last == (initial.uid and 0xffffffffL) && baseline.rules.isEmpty())
            closeRules()
            val disabled = example.getJSONObject("disabled")
            append(listOf(disabled))
            refresh()
            val current = compose.runOnIdle { session.letters.toList() }
            check(current.size == 2 && current.none { it.read || it.starred })
            val paused = current.single { it.subject == disabled.getString("subject") }
            val advanced = MailRules.load(c, account)
            check(advanced.cursor?.last == (paused.uid and 0xffffffffL)) { "Disabled refresh failed to advance the cursor" }
            check(advanced.pending == null && !advanced.mailboxChanged)
            marker("Disabled cursor confirmed")
            runExample(c, advanced, target, example)
        } finally {
            SSLContext.setDefault(original)
            try {
                inst.runOnMainSync { monitor.lastActivity?.finish() }
                inst.removeMonitor(monitor)
            } finally {
                if (Vault.accounts(c) == listOf(account)) {
                    MailRules.remove(c, account)
                    Offline(c).remove(account)
                    OfflineFlags(c).remove(account)
                    Vault.replace(c, emptyList())
                }
            }
        }
    }

    private fun append(messages: List<JSONObject>) {
        val mime = Session.getInstance(Properties())
        val rows = messages.map { item ->
            MimeMessage(mime).apply {
                setFrom(InternetAddress(item.getString("fromAddress"), item.getString("from"), "UTF-8"))
                for (field in listOf("to", "cc")) {
                    val array = item.getJSONArray(field)
                    val type = if (field == "to") Message.RecipientType.TO else Message.RecipientType.CC
                    for (j in 0 until array.length()) addRecipient(type, InternetAddress(array.getString(j), true))
                }
                subject = item.getString("subject")
                sentDate = Date()
                setText("Body")
                saveChanges()
            }
        }
        Mail.opened(account, "INBOX", Folder.READ_WRITE) { it.appendMessages(rows.toTypedArray()) }
    }

    private fun ready(page: Page) {
        compose.waitUntil(180_000) {
            compose.runOnUiThread {
                session.account == account && session.page == page && !session.busy && !session.sending &&
                    !session.moving && !session.restoring
            }
        }
        compose.waitForIdle()
    }

    private fun shown(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil(90_000) {
            compose.onAllNodes(matcher).fetchSemanticsNodes(atLeastOneRootRequired = false).size == 1
        }
        val node = compose.onNode(matcher)
        if (!node.isDisplayed()) node.performScrollTo()
        return node.assertIsDisplayed()
    }

    private fun click(label: String) = shown(hasText(label) and hasClickAction() and isEnabled()).performClick()

    private fun marker(text: String) {
        InstrumentationRegistry.getInstrumentation().sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$text $run\n")
        })
    }

    private fun openRules(target: String) {
        shown(hasContentDescription("Konten und Ordner")).performClick()
        ready(Page.Folders)
        check(compose.runOnIdle { target in session.folders })
        val open = hasText("Filterregeln") and hasClickAction()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(open)
        shown(open).performClick()
        shown(hasText("Regel hinzufügen") and isEnabled())
    }

    private fun closeRules() {
        click("Zurück")
        shown(hasContentDescription("Zurück") and hasClickAction()).performClick()
        ready(Page.Inbox)
    }

    private fun toggle(n: Int) = hasContentDescription("Regel $n aktiv")

    private fun createDisabled(first: String) {
        click("Regel hinzufügen")
        shown(hasText("Speichern") and hasClickAction()).assertIsNotEnabled()
        shown(hasContentDescription("Feld 1")).performClick()
        click("Betreff")
        shown(hasContentDescription("Vergleich 1")).performClick()
        click("beginnt mit")
        shown(hasText("Vergleichstext 1") and hasSetTextAction()).performTextReplacement(first)
        click("Speichern")
        shown(toggle(1) and isEnabled() and isOn()).performClick()
        shown(toggle(1) and isEnabled() and isOff())
    }

    private fun editRules(target: String, second: String) {
        click("Regeln neu laden")
        shown(toggle(2)).assertIsOff().assertIsNotEnabled()
        shown(hasText("Zielordner nicht verfügbar. Bitte die Regel ändern."))
        shown(hasContentDescription("Regel 2 ändern")).performClick()
        val save = hasText("Speichern") and hasClickAction()
        shown(save).assertIsNotEnabled()
        click(target)
        shown(save).assertIsEnabled()
        click("Bedingung hinzufügen")
        shown(save).assertIsNotEnabled()
        click("Bedingung hinzufügen")
        click("Bedingung 2 entfernen")
        shown(hasContentDescription("Feld 2")).performClick()
        click("Betreff")
        shown(hasContentDescription("Vergleich 2")).performClick()
        click("beginnt mit")
        val needle = hasText("Vergleichstext 2") and hasSetTextAction()
        shown(needle).performTextReplacement(second)
        shown(needle).assertTextContains(second)
        click("Speichern")
        shown(toggle(2) and isEnabled()).assertIsOff()
        shown(hasText("Betreff beginnt mit „$second“"))
        for (i in 2..4) {
            shown(toggle(i) and isEnabled() and isOff()).performClick()
            shown(toggle(i) and isEnabled() and isOn())
        }
        shown(toggle(1)).assertIsOff()
        closeRules()
    }

    private fun refresh() {
        shown(hasContentDescription("Aktualisieren") and isEnabled()).performClick()
        ready(Page.Inbox)
        check(compose.runOnIdle { session.folder == "INBOX" && session.feedback.isEmpty() })
    }

    private fun runExample(c: Context, advanced: RuleState, target: String, example: JSONObject) {
        val rules = DeviceRules(example.getJSONArray("rules"), target)
        openRules(target)
        createDisabled(rules.first)
        val first = MailRules.load(c, account)
        check(first == advanced.copy(rules = rules.start.take(1)))
        MailRules.save(c, account, first, rules.start, false)
        editRules(target, rules.second)
        val active = advanced.copy(rules = rules.expected)
        check(MailRules.load(c, account) == active)
        refresh()
        check(Mail.list(account, "INBOX").size == 2 && Mail.list(account, target).isEmpty())
        val array = example.getJSONArray("arrivals")
        val arrivals = List(array.length()) { array.getJSONObject(it) }
        fun subject(action: String) = arrivals.single { it.optString("expected") == action }.getString("subject")
        append(arrivals)
        refresh()
        val stored = MailRules.load(c, account)
        val shown = compose.runOnIdle { session.letters.toList() }
        check(shown.size == arrivals.size + 1 && shown.none { it.read })
        check(shown.single { it.starred }.subject == subject("star"))
        check(Mail.list(account, target).single().subject == subject("move"))
        val latest = shown.single { it.subject == arrivals.last().getString("subject") }
        check(stored == active.copy(cursor = requireNotNull(active.cursor).copy(last = latest.uid and 0xffffffffL)))
        marker("First match confirmed")
        val flag = Flags(rules.keyword)
        compose.waitUntil(90_000) {
            Mail.opened(account, "INBOX", Folder.READ_ONLY) { box ->
                val messages = box.messages
                box.fetch(messages, javax.mail.FetchProfile().apply { add(javax.mail.FetchProfile.Item.FLAGS) })
                messages.size == shown.size && messages.none { it.isSet(Flags.Flag.FLAGGED) || it.flags.contains(flag) }
            }
        }
        refresh()
        check(compose.runOnIdle {
            session.letters.map { it.uid }.toSet() == shown.map { it.uid }.toSet() &&
                session.letters.none { it.read || it.starred }
        })
        check(MailRules.load(c, account) == stored)
        marker("No replay confirmed")
    }
}

private class DeviceRules(source: JSONArray, target: String) {
    val expected = List(source.length()) { index ->
        val item = source.getJSONObject(index)
        val conditions = item.getJSONArray("conditions")
        val parts = List(conditions.length()) { j ->
            val part = conditions.getJSONObject(j)
            RuleCondition(RuleField.valueOf(part.getString("field").uppercase()),
                RuleOperator.valueOf(part.getString("operator").uppercase()), part.getString("value"))
        }
        val action = item.getJSONObject("action")
        val enabled = item.getBoolean("enabled")
        when (action.getString("type")) {
            "flag" -> MailRule(enabled, parts, RuleAction.STAR)
            "label" -> MailRule(enabled, parts, RuleAction.KEYWORD, action.getString("value"))
            "move" -> {
                check(target.removePrefix("INBOX.") == action.getString("value"))
                MailRule(enabled, parts, RuleAction.MOVE, target)
            }
            else -> error("Unknown action")
        }
    }
    val start = expected.map {
        if (it.action == RuleAction.MOVE) it.copy(enabled = false, conditions = it.conditions.take(1), value = "Removed")
        else it.copy(enabled = false)
    }
    val first = expected.first().conditions.single().needle
    val second = expected[1].conditions[1].needle
    val keyword = expected.single { it.action == RuleAction.KEYWORD }.value
}
