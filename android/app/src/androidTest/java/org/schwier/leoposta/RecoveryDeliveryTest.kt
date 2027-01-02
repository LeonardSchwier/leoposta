package org.schwier.leoposta

import android.app.Instrumentation
import android.app.job.JobScheduler
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Process
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import javax.net.ssl.SSLContext
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

internal fun requireEmptyOutbox(context: Context, account: Account) {
    val prefix = monitorKey(account, "scheduled") + "."
    val jobs = context.getSystemService(JobScheduler::class.java).allPendingJobs
    check(jobs.none { it.extras.getString("token")?.startsWith(prefix) == true }) { "Delivery job still pending" }
    check(Outbox.list(context, account).isEmpty()) { "A delayed submission remains in the outbox" }
}

class RecoveryDeliveryTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun recoverUnconfirmedDelivery() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the dedicated recovery runner", args.containsKey("recoveryRun"))
        val run = requireNotNull(args.getString("recoveryRun"))
        require(run.matches(Regex("[a-f0-9]{16}")))
        val phase = requireNotNull(args.getString("recoveryPhase"))
        require(phase in setOf("submit", "resume", "resend", "cleanup"))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val device = DeviceCredential(compose)
        device.checkEmulator()
        val account = Account("outgoing-$run@example.test", "pass", "localhost", "localhost", 19996, 19467)
        val store = DraftStore(context)

        fun cleanup() {
            device.checkEmulator()
            val accounts = Vault.accounts(context)
            if (accounts.isEmpty()) return
            check(accounts == listOf(account)) { "Unexpected account in recovery emulator" }
            Outbox.remove(context, account)
            store.delete(account)
            Vault.replace(context, emptyList())
            requireEmptyOutbox(context, account)
            check(Vault.accounts(context).isEmpty())
        }

        if (phase == "cleanup") {
            cleanup()
        } else {
            val submit = phase == "submit"
            if (submit) {
                check(Vault.accounts(context).isEmpty() && !store.file(account).baseFile.exists())
            } else {
                check(Vault.accounts(context) == listOf(account))
            }
            var preserve = false
            try {
                if (submit) Vault.replace(context, listOf(account)) else checkDraft(store, account, run)
                check(Vault.accounts(context) == listOf(account))
                requireEmptyOutbox(context, account)
                val pin = requireNotNull(args.getString("recoveryPin"))
                require(pin.matches(Regex("[0-9]{6}")))
                val previous = SSLContext.getDefault()
                val monitor = instrumentation.addMonitor(MainActivity::class.java.name, null, false)
                try {
                    SSLContext.setDefault(device.loopback(requireNotNull(args.getString("recoveryCert"))))
                    val ui = instrumentation.uiAutomation
                    context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    device.confirmPin(ui, pin, if (submit) "Schreiben" else "Neue Nachricht")
                    if (submit) {
                        submitMessages(run)
                    } else {
                        awaitText("Lokaler Entwurf wiederhergestellt")
                    }
                    checkBlocked(run)
                    checkDraft(store, account, run)
                    requireEmptyOutbox(context, account)
                    if (phase == "resend") {
                        compose.onNodeWithText("Geprüft – nicht zugestellt").performScrollTo().assertIsEnabled().performClick()
                        awaitText("Entwurf freigegeben. Zum Senden erneut bestätigen.")
                        compose.onNodeWithText("Geprüft – nicht zugestellt").assertDoesNotExist()
                        val delay = compose.onNode(isToggleable() and hasText("Versand 30 Sekunden zurückhalten"))
                        delay.performScrollTo()
                        if (delay.fetchSemanticsNode().config[androidx.compose.ui.semantics.SemanticsProperties.ToggleableState] ==
                            androidx.compose.ui.state.ToggleableState.On) delay.performClick()
                        delay.assertIsOff()
                        for (value in listOf("dropped-once-$run@example.test", "Unconfirmed $run", "Single delivery $run")) {
                            compose.onNodeWithText(value).performScrollTo().assertIsDisplayed().assertIsEnabled()
                        }
                        checkDraft(store, account, run, uncertain = false)
                        requireEmptyOutbox(context, account)
                        val send = compose.onNodeWithText("Senden")
                        send.assertIsDisplayed().assertIsEnabled()
                        send.performSemanticsAction(SemanticsActions.OnClick) { click ->
                            val current = ViewModelProvider(monitor.lastActivity as MainActivity)[UiSession::class.java]
                            check(current.account == account && current.page == Page.Write)
                            check(!current.sending && !current.busy && !current.uncertain && !current.restoring)
                            check(!current.delaySend)
                            check(click())
                            check(current.sending)
                            instrumentation.sendStatus(0, Bundle().apply {
                                putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nRecovery unlocked $run\n")
                            })
                        }
                        awaitText("Nachricht gesendet")
                        compose.onNodeWithText("Schreiben").assertIsDisplayed()
                    } else if (!submit) {
                        compose.onNodeWithText("Als gesendet abschließen").performScrollTo().performClick()
                        awaitText("Schreiben")
                        compose.onNodeWithText("Senden").assertDoesNotExist()
                    }
                    if (!submit) {
                        check(store.read(account) == null && !store.file(account).baseFile.exists())
                        requireEmptyOutbox(context, account)
                    }
                } finally {
                    SSLContext.setDefault(previous)
                    instrumentation.runOnMainSync { monitor.lastActivity?.finish() }
                    instrumentation.removeMonitor(monitor)
                }
                device.checkEmulator()
                check(Vault.accounts(context) == listOf(account))
                preserve = true
            } finally {
                if (!preserve) cleanup()
            }
        }
        instrumentation.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nRecovery $phase passed $run pid=${Process.myPid()}\n")
        })
    }

    private fun submitMessages(run: String) {
        val write = compose.onNodeWithText("Schreiben")
        val refresh = hasContentDescription("Aktualisieren") and isEnabled()
        compose.waitUntil(180_000) { compose.onAllNodes(refresh).fetchSemanticsNodes().isNotEmpty() }
        write.performClick()
        val delay = compose.onNode(isToggleable() and hasText("Versand 30 Sekunden zurückhalten"))
        delay.performScrollTo().assertIsOn().performClick().assertIsOff()
        fill("An", "recipient-$run@example.test")
        fill("Cc", "cc-$run@example.test")
        fill("Bcc", "bcc-$run@example.test")
        fill("Betreff", "Delivered $run")
        fill("Nachricht", "Grüße aus Compose $run")
        val send = compose.onNodeWithText("Senden")
        send.assertIsEnabled().performClick()
        awaitText("Nachricht gesendet")
        write.assertIsDisplayed().performClick()
        delay.performScrollTo().assertIsOff()
        fill("An", "dropped-once-$run@example.test")
        fill("Betreff", "Unconfirmed $run")
        fill("Nachricht", "Single delivery $run")
        send.assertIsEnabled().performClick()
        awaitText("Versand unklar. Bitte „Gesendet“ prüfen.")
    }

    private fun checkDraft(store: DraftStore, account: Account, run: String, uncertain: Boolean = true) {
        val draft = checkNotNull(store.read(account))
        check(draft.uncertain == uncertain && draft.to == "dropped-once-$run@example.test")
        check(draft.subject == "Unconfirmed $run" && draft.body == "Single delivery $run")
        check(draft.cc.isEmpty() && draft.bcc.isEmpty() && draft.uploads.isEmpty())
        check(draft.sender.isEmpty() && !draft.richText && draft.folder == null && draft.uid == null)
    }

    private fun checkBlocked(run: String) {
        compose.onNodeWithText("Senden").assertIsNotEnabled()
        compose.pressMailKey(android.view.KeyEvent.KEYCODE_ENTER, android.view.KeyEvent.META_CTRL_ON)
        compose.onNodeWithText("Senden").assertIsNotEnabled()
        compose.onNodeWithText("Versandstatus unklar. Prüfe „Gesendet“ und den Empfänger, bevor du erneut sendest.")
            .performScrollTo().assertIsDisplayed()
        for (value in listOf("dropped-once-$run@example.test", "Unconfirmed $run", "Single delivery $run")) {
            compose.onNodeWithText(value).performScrollTo().assertIsDisplayed().assertIsNotEnabled()
        }
        compose.onNodeWithText("Als gesendet abschließen").assertIsEnabled()
    }

    private fun awaitText(text: String) {
        compose.waitUntil(180_000) { compose.onNodeWithText(text).isDisplayed() }
    }

    private fun fill(label: String, value: String) {
        compose.onNode(hasText(label) and hasSetTextAction()).performScrollTo().performTextReplacement(value)
    }
}
