package org.schwier.leoposta

import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Intent
import android.net.NetworkCapabilities
import androidx.compose.ui.semantics.SemanticsActions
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

class QueuedDeliveryDeviceTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun queueWhileMailRoutesAreUnavailable() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated queued delivery runner", args.containsKey("queueRun"))
        val dav = DeviceDav(compose, "queue")
        dav.device.checkEmulator()
        val encoded = requireNotNull(args.getString("queueData"))
        require(encoded.length in 1..8192)
        val contract = JSONObject(Base64.getUrlDecoder().decode(encoded).decodeToString())
        val attachment = contract.getJSONObject("attachment")
        val name = attachment.getString("name")
        val bytes = attachment.getString("text").encodeToByteArray()
        val body = contract.getString("body")
        require(contract.getInt("submissions") == 1 && name == "notes.txt" && bytes.isNotEmpty())
        val account = Account("queue-${dav.run}@example.test", "pass", "localhost", "localhost", 19972, 19463)
        val recipient = "destination-${dav.run}@example.test"
        val subject = "Queued delivery ${dav.run}"
        val context = dav.context
        val draft = DraftStore(context)
        val scheduler = context.getSystemService(JobScheduler::class.java)
        val service = ComponentName(context, DeliveryJob::class.java)
        fun jobs() = scheduler.allPendingJobs.filter { it.service == service }
        check(Vault.accounts(context).isEmpty() && jobs().isEmpty())
        check(!draft.file(account).baseFile.exists())
        val inst = InstrumentationRegistry.getInstrumentation()
        val previous = SSLContext.getDefault()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            SSLContext.setDefault(dav.tls)
            Vault.replace(context, listOf(account))
            requireEmptyOutbox(context, account)
            draft.save(account, Draft("", "", "", null, null, listOf(Upload(name, bytes)), false))
            context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            dav.device.confirmPin(dav.ui, dav.pin, "Neue Nachricht")
            val activity = monitor.lastActivity as MainActivity
            val session = compose.runOnIdle { ViewModelProvider(activity)[UiSession::class.java] }
            compose.waitUntil(180_000) {
                compose.runOnUiThread {
                    session.account == account && session.page == Page.Write && !session.busy && !session.restoring
                }
            }
            dav.shown(hasText(name))
            val delay = compose.onNode(isToggleable() and hasText("Versand 30 Sekunden zurückhalten"))
            delay.performScrollTo().assertIsOn()
            dav.transition("Disconnect queued mail", false, account.imapPort, account.smtpPort)
            fun fill(label: String, value: String) {
                val field = compose.onNode(hasText(label) and hasSetTextAction()).performScrollTo().performClick()
                field.performTextReplacement(value)
                check(field.fetchSemanticsNode().config[SemanticsProperties.EditableText].text == value)
            }
            fill("An", recipient)
            fill("Betreff", subject)
            fill("Nachricht", body)
            delay.performScrollTo().assertIsOn()
            check(jobs().isEmpty())
            requireEmptyOutbox(context, account)
            val send = compose.onNodeWithText("Senden").assertIsDisplayed().assertIsEnabled()
            var clicked = 0L
            send.performSemanticsAction(SemanticsActions.OnClick) { click ->
                check(session.account == account && session.page == Page.Write && session.delaySend)
                check(!session.sending && !session.busy && !session.uncertain && !session.restoring)
                check(session.to == recipient && session.cc.isEmpty() && session.bcc.isEmpty())
                check(session.subject == subject && session.body == body)
                check(session.uploads.single().name == name && session.uploads.single().bytes.contentEquals(bytes))
                clicked = System.currentTimeMillis()
                check(click())
                check(session.sending)
            }
            compose.waitUntil(30_000) {
                compose.runOnUiThread { session.page == Page.Inbox && !session.sending && session.undoToken != null }
            }
            val job = jobs().single()
            val token = requireNotNull(job.extras.getString("token"))
            check(token.startsWith(monitorKey(account, "scheduled") + "."))
            check(job.isPersisted && !job.isPeriodic)
            check(job.requiredNetwork?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true)
            check(job.minLatencyMillis in 1L..30_000L)
            check(scheduler.getPendingJob(job.id)?.extras?.getString("token") == token)
            check(Outbox.indexed(context, token))
            val slot = DraftStore(context, "scheduled-$token")
            val encrypted = slot.file(account).readFully().decodeToString()
            for (value in listOf(recipient, subject, body, name, bytes.decodeToString(), Base64.getEncoder().encodeToString(bytes))) {
                check(!encrypted.contains(value))
            }
            val saved = checkNotNull(slot.read(account))
            check(!saved.uncertain && saved.to == recipient && saved.cc.isEmpty() && saved.bcc.isEmpty())
            check(saved.subject == subject && saved.body == body && saved.uploads.single().name == name)
            assertArrayEquals(bytes, saved.uploads.single().bytes)
            check(draft.read(account) == null && !draft.file(account).baseFile.exists())
            val queued = Outbox.list(context, account).single()
            check(queued.token == token && queued.due in clicked + 30_000L..System.currentTimeMillis() + 30_000L)
            check(compose.runOnIdle { session.undoToken == token && session.account == account })
            compose.onNodeWithText("Zurücknehmen").assertIsDisplayed().assertIsEnabled()
            check(System.currentTimeMillis() < queued.due)
            dav.transition("Reconnect queued mail", true, account.imapPort, account.smtpPort)
            check(System.currentTimeMillis() < queued.due)
            check(Outbox.indexed(context, token))
            dav.marker("Verified routes before dispatch")
            compose.waitUntil(600_000) {
                !Outbox.indexed(context, token) && !slot.file(account).baseFile.exists() && jobs().isEmpty()
            }
            check(System.currentTimeMillis() >= queued.due)
            check(slot.read(account) == null && draft.read(account) == null)
            requireEmptyOutbox(context, account)
            check(Vault.accounts(context) == listOf(account))
        } finally {
            try {
                inst.runOnMainSync { monitor.lastActivity?.finish() }
                inst.removeMonitor(monitor)
                dav.device.checkEmulator()
                if (Vault.accounts(context) == listOf(account)) {
                    Outbox.remove(context, account)
                    draft.delete(account)
                    Offline(context).remove(account)
                    OfflineFlags(context).remove(account)
                    Vault.replace(context, emptyList())
                }
            } finally {
                SSLContext.setDefault(previous)
            }
        }
        check(Vault.accounts(context).isEmpty())
        dav.marker("Verified queued delivery")
    }
}
