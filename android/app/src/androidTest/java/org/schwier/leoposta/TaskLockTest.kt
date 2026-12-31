package org.schwier.leoposta

import android.content.Intent
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import okhttp3.Call
import okhttp3.EventListener
import okhttp3.Response
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class TaskLockTest {
    @get:Rule val compose = deviceActivityRule()

    private class ParentReceipt : EventListener() {
        val arrived = CountDownLatch(1)
        val resume = CountDownLatch(1)
        val deletes = AtomicInteger()
        @Volatile private var confirmed: Call? = null
        @Volatile var released = false

        override fun callStart(call: Call) {
            if (call.request().method == "DELETE") deletes.incrementAndGet()
        }

        override fun responseHeadersEnd(call: Call, response: Response) {
            if (response.isSuccessful && response.request.method == "DELETE" &&
                response.request.url.pathSegments.last() == "parent.ics") confirmed = call
        }

        override fun callEnd(call: Call) {
            if (call !== confirmed) return
            arrived.countDown()
            released = resume.await(150, TimeUnit.SECONDS)
        }
    }

    private fun openTasks(dav: DeviceDav, count: Int) {
        dav.shown(hasContentDescription("Konten und Ordner")).performClick()
        dav.click("Kalender & Kontakte")
        dav.click("Aufgaben")
        dav.shown(hasText(if (count == 1) "1 Eintrag" else "$count Einträge"))
    }

    @Test fun stoppingTheActivityAfterDeletingTheParentProtectsItsStep() {
        assumeTrue("Requires the isolated task runner", InstrumentationRegistry.getArguments().containsKey("taskRun"))
        val receipt = ParentReceipt()
        val dav = DeviceDav(compose, "task", receipt)
        val owner = "stop-" + dav.run
        val account = Account("$owner@example.test", "pass", "localhost", "localhost", 1, 1)
        val login = DavLogin("https://localhost:19989/$owner/list/", owner, "pass")
        dav.launch(account, login, DavKind.Task) { activity ->
            val (files, session) = compose.runOnUiThread {
                val registry = ViewModelProvider(activity)
                registry[DavFileSession::class.java] to registry[TaskWriteSession::class.java]
            }
            val grant = compose.runOnUiThread { requireNotNull(files.access) }
            val step = dav.client.list(login, DavKind.Task).single { it.document.field("UID") == "stay" }
            openTasks(dav, 2)
            val delete = hasContentDescription("Parent löschen") and hasClickAction() and isEnabled()
            compose.onNode(hasScrollToIndexAction()).performScrollToNode(delete)
            dav.shown(delete).performClick()
            dav.shown(hasText("Aufgabe und 1 Schritt löschen?"))
            try {
                dav.shown(hasText("Löschen") and hasClickAction() and isEnabled() and hasAnyAncestor(isDialog())).performClick()
                check(receipt.arrived.await(120, TimeUnit.SECONDS))
                dav.shown(hasText("Kontakte") and hasClickAction()).assertIsNotEnabled()
                dav.shown(hasText("Zurück") and hasClickAction()).assertIsNotEnabled()
                check(compose.runOnUiThread { session.writing && activity.moveTaskToBack(true) })
                compose.waitUntil(120_000) {
                    compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED && files.access == null }
                }
            } finally {
                receipt.resume.countDown()
            }
            compose.waitUntil(120_000) {
                compose.runOnUiThread { !session.writing && session.pending(account, login) != null }
            }
            check(receipt.released && receipt.deletes.get() == 1)
            val current = dav.client.list(login, DavKind.Task).single()
            check(current.href == step.href && current.etag == step.etag && current.document.raw == step.document.raw)
            dav.context.startActivity(Intent(dav.context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            dav.device.confirmPin(dav.ui, dav.pin, account.email)
            check(compose.runOnUiThread { files.access != null && files.access !== grant })
            openTasks(dav, 1)
            dav.shown(hasText("Ergebnis prüfen", substring = true))
            dav.click("Ergebnis geprüft")
            compose.waitUntil(90_000) { compose.runOnUiThread { session.pending(account, login) == null } }
            check(receipt.deletes.get() == 1 && dav.client.list(login, DavKind.Task).single().etag == step.etag)
            dav.marker("Stopped after parent receipt")
        }
    }
}
