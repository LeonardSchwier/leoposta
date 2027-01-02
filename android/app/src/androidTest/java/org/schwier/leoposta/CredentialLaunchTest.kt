package org.schwier.leoposta

import android.app.Instrumentation
import android.app.Notification
import android.app.NotificationManager
import android.content.Intent
import android.os.Bundle
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import javax.net.ssl.SSLContext
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class CredentialLaunchTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun oneConfirmationOpensTheRealActivity() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the dedicated Android 10 device runner", args.containsKey("unlockRun"))
        val run = requireNotNull(args.getString("unlockRun"))
        val pin = requireNotNull(args.getString("unlockPin"))
        require(run.matches(Regex("[a-f0-9]{16}")) && pin.matches(Regex("[0-9]{6}")))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        val device = DeviceCredential(compose)
        device.checkEmulator()
        val setting = TestMonitoring(context)
        check(Vault.accounts(context).isEmpty() && !Vault.monitoring(context)) { "Use a fresh emulator with no accounts" }
        val account = "unlock-$run@example.test"
        val previous = SSLContext.getDefault()
        val monitor = instrumentation.addMonitor(MainActivity::class.java.name, null, false)
        try {
            SSLContext.setDefault(device.loopback(requireNotNull(args.getString("unlockCert"))))
            val ui = instrumentation.uiAutomation
            val start = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(start)
            device.confirmPin(ui, pin, "Konto hinzufügen")
            fill("E-Mail-Adresse", account)
            fill("Passwort", "pass")
            fill("IMAP-Server", "localhost")
            fill("Port", "19994")
            fill("SMTP-Server", "localhost")
            compose.onNodeWithText("Konto speichern").performScrollTo().performClick()
            val message = compose.onNodeWithText("Device $run")
            compose.waitUntil(180_000) { message.isDisplayed() }
            message.performClick()
            val body = hasText("Opened $run", substring = true)
            compose.waitUntil(180_000) { compose.onAllNodes(body).fetchSemanticsNodes().isNotEmpty() }
            compose.onNode(body).performScrollTo().assertIsDisplayed()
            compose.onNodeWithContentDescription("Zurück").performClick()
            compose.waitUntil(180_000) { compose.onNodeWithText("Schreiben").isDisplayed() && message.isDisplayed() }

            val activity = monitor.lastActivity as MainActivity
            val imports = compose.runOnUiThread { ViewModelProvider(activity)[AccountImportState::class.java] }
            val saved = Vault.accounts(context).single()
            check(saved.email == account && !imports.warning.value)
            var stopped = false
            imports.saveColor(AccountAddition(saved, AccountColor.Pink)) { _, _ ->
                background(activity)
                stopped = true
                throw java.io.IOException("Test fixture unavailable")
            }
            check(stopped && imports.warning.value)
            context.startActivity(start)
            device.cancelCredential(ui)
            message.assertDoesNotExist()
            val warning = "Kontofarbe nicht gespeichert"
            compose.onNodeWithText(warning).assertDoesNotExist()
            compose.onNodeWithText("Entsperren").performClick()
            val retryWindow = device.credentialWindow(ui)
            val prior = monitor.lastActivity
            instrumentation.runOnMainSync { prior.recreate() }
            compose.waitUntil(120_000) {
                compose.runOnUiThread {
                    val next = monitor.lastActivity as? MainActivity
                    next != null && next !== prior && next.lifecycle.currentState.isAtLeast(Lifecycle.State.CREATED)
                }
            }
            device.confirmPin(ui, pin, warning, retryWindow)
            compose.onNodeWithText(warning).assertIsDisplayed()
            compose.onNodeWithText("Verstanden").performClick()
            compose.waitUntil(90_000) { compose.onNodeWithText("Schreiben").isDisplayed() }
            compose.onNodeWithText(warning).assertDoesNotExist()
            check(!imports.warning.value && Vault.accounts(context) == listOf(saved))
            compose.waitUntil(180_000) { message.isDisplayed() }
            instrumentation.sendStatus(0, Bundle().apply {
                putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nColor warning stayed private until unlock $run\n")
            })
            instrumentation.sendStatus(0, Bundle().apply {
                putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nCredential retry and recreation passed $run\n")
            })
            checkNotification(instrumentation, monitor.lastActivity as MainActivity, run)
        } finally {
            instrumentation.runOnMainSync { monitor.lastActivity?.finish() }
            instrumentation.removeMonitor(monitor)
            SSLContext.setDefault(previous)
            val saved = Vault.accounts(context).singleOrNull()
            if (saved != null && saved.email == account) {
                setting.restore {
                    MonitorPlan.cancel(context)
                    instrumentation.runOnMainSync { MailMonitor.stop(context) }
                    context.getSystemService(NotificationManager::class.java).cancel(2)
                    MonitorPlan.remove(context, saved)
                    Vault.replace(context, emptyList())
                }
            }
        }
    }

    private fun background(activity: MainActivity) {
        check(compose.runOnUiThread { activity.moveTaskToBack(true) })
        compose.waitUntil(120_000) {
            compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED }
        }
    }

    private fun checkNotification(instrumentation: Instrumentation, activity: MainActivity, run: String) {
        val manager = activity.getSystemService(NotificationManager::class.java)
        check(manager.activeNotifications.none { it.id == 2 })
        compose.onNodeWithContentDescription("Konten und Ordner").performClick()
        compose.onNodeWithText("Mailüberwachung aktivieren").performScrollTo().performClick()
        compose.onNodeWithText("Überwachung für alle Konten beenden").performScrollTo().assertIsDisplayed()
        compose.waitUntil(90_000) { manager.activeNotifications.any { it.id == 1 } }
        val foreground = manager.activeNotifications.single { it.id == 1 }.notification
        check(foreground.channelId == "monitor" && foreground.visibility == Notification.VISIBILITY_SECRET)
        check(foreground.flags and Notification.FLAG_FOREGROUND_SERVICE != 0)
        check(foreground.flags and Notification.FLAG_ONGOING_EVENT != 0)
        check(foreground.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() == "Mailüberwachung aktiv")
        check(foreground.extras.getCharSequence(Notification.EXTRA_TEXT).isNullOrEmpty())
        val stop = foreground.actions.single()
        check(stop.title.toString() == "Beenden" && stop.actionIntent.creatorPackage == activity.packageName)
        background(activity)
        check(manager.activeNotifications.none { it.id == 2 })
        instrumentation.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nActivity stopped for IDLE $run\n")
        })
        compose.waitUntil(180_000) { manager.activeNotifications.any { it.id == 2 } }
        check(compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED })
        val mail = manager.activeNotifications.single { it.id == 2 }.notification
        check(mail.channelId == "mail" && mail.visibility == Notification.VISIBILITY_SECRET)
        check(mail.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() == "Neue E-Mail")
        for (key in listOf(Notification.EXTRA_TEXT, Notification.EXTRA_BIG_TEXT, Notification.EXTRA_SUB_TEXT)) {
            check(mail.extras.getCharSequence(key).isNullOrEmpty())
        }
        check(mail.tickerText.isNullOrEmpty())
        check(manager.activeNotifications.count { it.id == 2 } == 1)
        stop.actionIntent.send()
        compose.waitUntil(90_000) {
            !Vault.monitoring(activity) && manager.activeNotifications.none { it.id in 1..3 }
        }
        check(activity.getSystemService(android.app.job.JobScheduler::class.java).allPendingJobs.none {
            it.service.className == MailCatchUp::class.java.name
        })
        instrumentation.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nForeground status and stop verified $run\n")
        })
        instrumentation.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nPrivate IDLE notification passed $run\n")
        })
    }

    private fun fill(label: String, value: String) {
        compose.onAllNodes(hasText(label) and hasSetTextAction()).onFirst()
            .performScrollTo().performTextReplacement(value)
    }
}
