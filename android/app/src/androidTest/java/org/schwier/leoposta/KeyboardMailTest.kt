package org.schwier.leoposta

import android.app.Instrumentation
import android.content.Intent
import android.os.Bundle
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.KeyEvent.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLContext
import androidx.compose.ui.semantics.SemanticsProperties
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

internal fun ComposeTestRule.pressMailKey(code: Int, modifiers: Int = 0, repeated: Boolean = false) {
    val inst = InstrumentationRegistry.getInstrumentation()
    waitForIdle()
    waitUntil(60_000) {
        inst.uiAutomation.rootInActiveWindow?.packageName?.toString() == inst.targetContext.packageName
    }
    val start = SystemClock.uptimeMillis()
    for (action in listOf(ACTION_DOWN, ACTION_UP)) {
        inst.sendKeySync(KeyEvent(start, SystemClock.uptimeMillis(), action, code,
            if (action == ACTION_DOWN && repeated) 1 else 0, modifiers,
            KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD))
    }
    waitForIdle()
}

class KeyboardMailTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var activity: MainActivity
    private lateinit var session: UiSession
    private lateinit var account: Account
    private lateinit var run: String

    @Test fun physicalKeysOnTheUnlockedActivity() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated keyboard runner", args.containsKey("keyRun"))
        run = requireNotNull(args.getString("keyRun"))
        val pin = requireNotNull(args.getString("keyPin"))
        val phase = requireNotNull(args.getString("keyPhase"))
        require(run.matches(Regex("[a-f0-9]{16}")) && pin.matches(Regex("[0-9]{6}")))
        require(phase == "browse" || phase == "compose")
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val device = DeviceCredential(compose)
        device.checkEmulator()
        check(Vault.accounts(context).isEmpty())
        account = Account("keys-$run@example.test", "pass", "localhost", "localhost", 19988, 19468)
        val drafts = DraftStore(context)
        check(!drafts.file(account).baseFile.exists())
        val original = SSLContext.getDefault()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            SSLContext.setDefault(device.loopback(requireNotNull(args.getString("keyCert"))))
            Vault.replace(context, listOf(account))
            context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            device.confirmPin(inst.uiAutomation, pin, account.email)
            session = compose.runOnIdle {
                activity = monitor.lastActivity as MainActivity
                ViewModelProvider(activity)[UiSession::class.java]
            }
            ready(Page.Inbox)
            shown(subjectRow("Thread"))
            if (phase == "browse") browse() else send()
            check(Vault.accounts(context) == listOf(account))
            check(drafts.read(account) == null)
            requireEmptyOutbox(context, account)
        } finally {
            SSLContext.setDefault(original)
            try {
                inst.runOnMainSync { monitor.lastActivity?.finish() }
                inst.removeMonitor(monitor)
            } finally {
                if (Vault.accounts(context) == listOf(account)) {
                    Outbox.remove(context, account)
                    drafts.delete(account)
                    Offline(context).remove(account)
                    OfflineFlags(context).remove(account)
                    Vault.replace(context, emptyList())
                }
            }
        }
    }

    private fun key(code: Int, modifiers: Int = 0, repeated: Boolean = false) =
        compose.pressMailKey(code, modifiers, repeated)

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
        compose.waitUntil(180_000) {
            compose.onAllNodes(matcher).fetchSemanticsNodes(atLeastOneRootRequired = false).size == 1
        }
        val node = compose.onNode(matcher)
        if (!node.isDisplayed()) node.performScrollTo()
        return node.assertIsDisplayed()
    }

    private fun click(text: String) = shown(hasText(text) and hasClickAction() and isEnabled()).performClick()

    private fun marker(text: String) {
        InstrumentationRegistry.getInstrumentation().sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$text $run\n")
        })
    }

    private fun reader(subject: String) {
        ready(Page.Reader)
        shown(hasText("Body $subject", substring = true))
        check(compose.runOnIdle { session.selected?.subject == subject && session.selected?.read == true })
    }

    private fun subjectRow(subject: String) =
        hasText(subject) and hasClickAction() and !hasSetTextAction() and hasAnyAncestor(hasScrollToIndexAction())

    private fun row(subject: String) {
        ready(Page.Inbox)
        val match = subjectRow(subject)
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(match)
        shown(match).performClick()
        reader(subject)
    }

    private fun staleSearch(term: String, refused: Boolean) {
        val arrived = CountDownLatch(1)
        val deliver = CountDownLatch(1)
        val active = CountDownLatch(1)
        val finish = CountDownLatch(1)
        val original = compose.runOnIdle { session.letters }
        val wanted = original.single { it.subject == "Thread" }
        val failed = AtomicBoolean(false)
        try {
            val previous = compose.runOnIdle {
                session.query = term
                checkNotNull(session.searchServer { a, folder, query, checkActive ->
                    try {
                        Mailboxes.find(a, folder, query, checkActive).also {
                            check(it.single().subject == "Leave")
                        }
                    } catch (error: javax.mail.MessagingException) {
                        failed.set(true)
                        throw error
                    } finally {
                        arrived.countDown()
                        check(deliver.await(120, TimeUnit.SECONDS))
                    }
                })
            }
            compose.waitUntil(120_000) { arrived.count == 0L }
            check(failed.get() == refused)
            val next = compose.runOnIdle {
                check(session.busy)
                session.query = "Thread"
                check(!session.busy)
                checkNotNull(session.searchServer { a, folder, query, checkActive ->
                    active.countDown()
                    check(finish.await(120, TimeUnit.SECONDS))
                    Mailboxes.find(a, folder, query, checkActive)
                })
            }
            compose.waitUntil(120_000) { active.count == 0L }
            deliver.countDown()
            compose.waitUntil(120_000) { previous.isCompleted }
            check(previous.isCancelled)
            check(compose.runOnIdle {
                session.busy && session.feedback.isEmpty() && session.letters === original &&
                    session.query == "Thread" && session.serverQuery.isEmpty()
            })
            finish.countDown()
            compose.waitUntil(120_000) { next.isCompleted }
            ready(Page.Inbox)
            check(compose.runOnIdle {
                session.serverQuery == "Thread" && session.query.isEmpty() &&
                    session.letters.single().uid == wanted.uid && session.feedback.startsWith("Serverergebnisse")
            })
            click("Suche „Thread“ beenden")
            ready(Page.Inbox)
            check(compose.runOnIdle { session.letters.map { it.uid } == original.map { it.uid } })
        } finally {
            deliver.countDown()
            finish.countDown()
        }
    }

    private fun shortcutHelp() {
        val inList = hasAnyAncestor(hasScrollToIndexAction())
        shown(hasText("Tastenkürzel") and hasAnyAncestor(isDialog()) and !inList)
        shown(hasText("Ctrl+K") and inList)
        shown(hasText("Tastenkürzel") and inList)
        shown(hasText("? / Ctrl+?") and inList)
    }

    private fun browse() {
        val filed = Mail.folders(account).single { it == "Filed" || it.endsWith(".Filed") }
        val palette = hasSetTextAction() and hasText("Befehle, Ordner, Nachrichten")
        key(KEYCODE_K, META_CTRL_ON)
        shown(palette and isFocused())
        key(KEYCODE_DPAD_DOWN)
        shown(hasText("Aktualisieren") and isSelected())
        key(KEYCODE_DPAD_UP)
        shown(hasText("Schreiben") and isSelected())
        key(KEYCODE_ESCAPE)
        compose.onNode(palette).assertDoesNotExist()
        key(KEYCODE_K, META_CTRL_ON)
        shown(palette and isFocused()).performTextReplacement("Filed")
        shown(hasText("Ordner · $filed"))
        key(KEYCODE_ENTER)
        ready(Page.Inbox)
        shown(hasText("Palette destination"))
        check(compose.runOnIdle { session.folder == filed })
        key(KEYCODE_K, META_CTRL_ON)
        shown(palette and isFocused()).performTextReplacement("INBOX")
        shown(hasText("Ordner · INBOX"))
        key(KEYCODE_ENTER)
        ready(Page.Inbox)
        shown(subjectRow("Thread"))
        key(KEYCODE_F10)
        ready(Page.Folders)
        shown(hasText("Konten & Ordner"))
        key(KEYCODE_ESCAPE)
        ready(Page.Inbox)
        key(KEYCODE_COMMA, META_CTRL_ON)
        shown(hasText("Einstellungen"))
        shown(hasText("Mailüberwachung aktivieren"))
        key(KEYCODE_ESCAPE)
        compose.onNodeWithText("Einstellungen").assertDoesNotExist()
        key(KEYCODE_SLASH, META_SHIFT_ON)
        shortcutHelp()
        key(KEYCODE_A)
        key(KEYCODE_ESCAPE)
        compose.onNodeWithText("Tastenkürzel").assertDoesNotExist()
        key(KEYCODE_K, META_CTRL_ON)
        shown(palette and isFocused()).performTextReplacement("Tastenkürzel")
        shown(hasText("Tastenkürzel") and hasClickAction() and isSelected())
        key(KEYCODE_ENTER)
        shortcutHelp()
        key(KEYCODE_ESCAPE)
        compose.onNodeWithText("Tastenkürzel").assertDoesNotExist()
        key(KEYCODE_SLASH)
        shown(hasSetTextAction() and isFocused())
        typeActions()
        shown(hasSetTextAction() and hasText("asduvnjk?"))
        check(compose.runOnIdle { session.query == "asduvnjk?" })
        key(KEYCODE_ESCAPE)
        shown(subjectRow("Thread"))
        check(compose.runOnIdle { session.query.isEmpty() })
        key(KEYCODE_SLASH)
        val search = hasSetTextAction() and isFocused()
        shown(search).performTextReplacement("reject-keyboard-search")
        click("Server durchsuchen · auch Empfänger und Text")
        ready(Page.Inbox)
        shown(hasText("Aktion fehlgeschlagen.", substring = true))
        check(compose.runOnIdle { session.query == "reject-keyboard-search" && session.letters.size == 6 })
        val route = "route-only@example.test"
        staleSearch("reject-keyboard-search", refused = true)
        staleSearch(route, refused = false)
        shown(hasSetTextAction()).performTextReplacement(route)
        click("Server durchsuchen · auch Empfänger und Text")
        ready(Page.Inbox)
        shown(subjectRow("Leave"))
        check(compose.runOnIdle { session.serverQuery == route && session.letters.single().subject == "Leave" })
        click("Suche „$route“ beenden")
        ready(Page.Inbox)
        shown(subjectRow("Thread"))
        key(KEYCODE_ESCAPE)
        check(Mail.list(account, "INBOX").all { !it.read && !it.starred })
        marker("Recipient and rejected searches confirmed")

        key(KEYCODE_SLASH)
        shown(search).performTextReplacement("Leave")
        shown(search and hasText("Leave"))
        shown(subjectRow("Leave"))
        compose.onNode(subjectRow("Thread")).assertDoesNotExist()
        compose.runOnIdle {
            for (code in listOf(KEYCODE_ESCAPE, KEYCODE_J)) {
                for (action in listOf(ACTION_DOWN, ACTION_UP)) activity.window.decorView.dispatchKeyEvent(KeyEvent(action, code))
            }
        }
        reader("Thread")
        key(KEYCODE_DPAD_DOWN)
        reader("Mark")
        key(KEYCODE_K)
        reader("Thread")
        key(KEYCODE_J)
        reader("Mark")
        key(KEYCODE_DPAD_DOWN, META_SHIFT_ON)
        ready(Page.Inbox)
        shown(hasText("2 ausgewählt"))
        key(KEYCODE_DPAD_UP, META_SHIFT_ON)
        shown(hasText("1 ausgewählt"))
        key(KEYCODE_DPAD_UP, META_SHIFT_ON)
        shown(hasText("2 ausgewählt"))
        key(KEYCODE_S)
        shown(hasText("2 Nachrichten ausgewählt"))
        click("Mit Stern markieren")
        shown(hasText("2 bestätigt", substring = true))
        check(Mail.list(account, "INBOX").filter { it.starred }.map { it.subject }.toSet() == setOf("Thread", "Mark"))
        key(KEYCODE_DPAD_DOWN, META_SHIFT_ON)
        shown(hasText("1 ausgewählt"))
        key(KEYCODE_ESCAPE)
        compose.onNodeWithText("1 ausgewählt").assertDoesNotExist()
        key(KEYCODE_J)
        reader("Thread")
        key(KEYCODE_S)
        ready(Page.Reader)
        check(compose.runOnIdle { session.selected?.starred == false })
        key(KEYCODE_S, repeated = true)
        ready(Page.Reader)
        check(compose.runOnIdle { session.selected?.starred == false })
        key(KEYCODE_DPAD_DOWN)
        reader("Mark")
        key(KEYCODE_U)
        ready(Page.Inbox)
        val rows = Mail.list(account, "INBOX")
        check(rows.filter { it.read }.map { it.subject } == listOf("Thread"))
        check(rows.filter { it.starred }.map { it.subject } == listOf("Mark"))
        marker("Navigation and flags confirmed")

        key(KEYCODE_K, META_CTRL_ON)
        shown(palette and isFocused()).performTextReplacement("Thread")
        shown(hasText("Thread\n", substring = true) and isSelected())
        key(KEYCODE_ENTER)
        reader("Thread")
        key(KEYCODE_ESCAPE)
        ready(Page.Inbox)
        row("File")
        key(KEYCODE_A)
        ready(Page.Inbox)
        shown(hasText("Archiviert"))
        row("Delete")
        key(KEYCODE_D)
        shown(hasText("Nachricht löschen?"))
        key(KEYCODE_A)
        click("Abbrechen")
        reader("Delete")
        check(Mail.list(account, "INBOX").count { it.subject == "Delete" } == 1)
        key(KEYCODE_FORWARD_DEL)
        shown(hasText("Nachricht löschen?"))
        click("Löschen")
        ready(Page.Inbox)
        shown(hasText("Gelöscht"))
        row("Move")
        key(KEYCODE_V)
        ready(Page.Move)
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(filed))
        click(filed)
        ready(Page.Inbox)
        shown(hasText("Verschoben nach $filed"))
        marker("Folder keys confirmed")

        val secret = Mail.folders(account).single { it == "Private" || it.endsWith(".Private") }
        key(KEYCODE_K, META_CTRL_ON)
        shown(palette and isFocused()).performTextReplacement("Private")
        shown(hasText("Ordner · $secret") and isSelected())
        key(KEYCODE_ENTER)
        ready(Page.Inbox)
        click("Protected")
        ready(Page.Reader)
        val field = hasText("PKCS#12-Passwort") and hasSetTextAction()
        shown(field).performClick()
        shown(field and isFocused())
        typeActions()
        val masked = shown(field and isFocused()).fetchSemanticsNode().config[SemanticsProperties.EditableText]
        check(masked.length == 9)
        check(compose.runOnIdle {
            session.page == Page.Reader && session.folder == secret && session.selected?.subject == "Protected"
        })
        marker("Private typing confirmed")
    }

    private fun typeActions() {
        for (code in listOf(KEYCODE_A, KEYCODE_S, KEYCODE_D, KEYCODE_U, KEYCODE_V, KEYCODE_N, KEYCODE_J, KEYCODE_K)) {
            key(code)
        }
        key(KEYCODE_SLASH, META_SHIFT_ON)
    }

    private fun send() {
        for ((code, modifier) in listOf(KEYCODE_C to 0, KEYCODE_N to META_CTRL_ON)) {
            key(code, modifier)
            ready(Page.Write)
            shown(hasText("Senden")).assertIsNotEnabled()
            key(KEYCODE_ENTER, META_CTRL_ON)
            ready(Page.Write)
            shown(hasText("Senden")).assertIsNotEnabled()
            key(KEYCODE_ESCAPE)
            shown(hasText("Entwurf verwerfen?"))
            click("Verwerfen")
            ready(Page.Inbox)
        }
        key(KEYCODE_N)
        ready(Page.Write)
        val delay = isToggleable() and hasText("Versand 30 Sekunden zurückhalten")
        shown(delay).assertIsOn().performClick().assertIsOff()
        val target = "keytarget-$run@example.test"
        val body = hasSetTextAction() and hasText("Nachricht")
        shown(hasSetTextAction() and hasText("An")).performTextReplacement("unvollständig")
        shown(hasSetTextAction() and hasText("Betreff")).performTextReplacement("Keyboard note")
        shown(body).performClick().assertIsFocused()
        typeActions()
        shown(body and hasText("asduvnjk?"))
        key(KEYCODE_ENTER, META_CTRL_ON)
        ready(Page.Write)
        shown(hasText("Senden")).assertIsNotEnabled()
        shown(hasSetTextAction() and hasText("An")).performTextReplacement(target)
        shown(hasText("Senden")).assertIsEnabled()
        shown(body).performClick().assertIsFocused()
        key(KEYCODE_ENTER, META_CTRL_ON, repeated = true)
        ready(Page.Write)
        check(compose.runOnIdle { session.body == "asduvnjk?" })
        key(KEYCODE_ENTER, META_CTRL_ON)
        ready(Page.Inbox)
        shown(hasText("Nachricht gesendet"))
        marker("Typing and send confirmed")

        key(KEYCODE_J)
        reader("Thread")
        key(KEYCODE_R)
        ready(Page.Write)
        shown(delay).assertIsOff()
        shown(hasSetTextAction() and hasText(target))
        shown(hasSetTextAction() and hasText("Re: Thread"))
        val original = compose.runOnIdle { session.body }
        check(original.contains("> Body Thread"))
        shown(body).performTextReplacement("Reply by keyboard\n" + original)
        shown(body).performClick().assertIsFocused()
        key(KEYCODE_ENTER, META_CTRL_ON)
        ready(Page.Inbox)
        shown(hasText("Nachricht gesendet"))
        marker("Thread reply confirmed")
    }
}
