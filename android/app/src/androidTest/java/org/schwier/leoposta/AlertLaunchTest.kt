package org.schwier.leoposta

import android.app.Instrumentation
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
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

class AlertLaunchTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun chosenFolderOpensAfterAuthentication() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated notification runner", args.containsKey("alertRun"))
        val run = requireNotNull(args.getString("alertRun"))
        val pin = requireNotNull(args.getString("alertPin"))
        val folder = requireNotNull(args.getString("alertFolder"))
        require(run.matches(Regex("[a-f0-9]{16}")) && pin.matches(Regex("[0-9]{6}")))
        require(folder == "Work" || folder == "INBOX.Work")
        val inst = InstrumentationRegistry.getInstrumentation()
        val device = DeviceCredential(compose)
        device.checkEmulator()
        val context = inst.targetContext
        val setting = TestMonitoring(context)
        val alerts = context.getSystemService(NotificationManager::class.java)
        check(Vault.accounts(context).isEmpty() && alerts.activeNotifications.none { it.id == 2 })
        val accounts = listOf("first", "second").map {
            Account("$it-$run@example.test", "pass", "localhost", "localhost", 19998, 19467)
        }
        val previous = SSLContext.getDefault()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            SSLContext.setDefault(device.loopback(requireNotNull(args.getString("alertCert"))))
            Vault.replace(context, accounts)
            check(Vault.accounts(context) == accounts)
            MonitorPlan.save(context, accounts.first(), emptySet())
            val start = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(start)
            val ui = inst.uiAutomation
            device.confirmPin(ui, pin, "First $run")
            chooseFolder(context, accounts, folder)
            find(hasText("First $run")).assertIsDisplayed()
            compose.onNodeWithContentDescription("Konten und Ordner").performClick()
            find(hasText("Mailüberwachung aktivieren")).performScrollTo().performClick()
            find(hasText("Überwachung für alle Konten beenden")).performScrollTo().assertIsDisplayed()
            compose.waitUntil(90_000) { alerts.activeNotifications.any { it.id == 1 } }

            val activity = monitor.lastActivity as MainActivity
            check(compose.runOnUiThread { activity.moveTaskToBack(true) })
            compose.waitUntil(120_000) {
                compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED }
            }
            check(alerts.activeNotifications.none { it.id == 2 })
            marker(inst, "Activity stopped for IDLE $run")
            compose.waitUntil(180_000) { alerts.activeNotifications.any { it.id == 2 } }
            val notice = alerts.activeNotifications.single { it.id == 2 }.notification
            check(notice.visibility == Notification.VISIBILITY_SECRET && notice.channelId == "mail")
            check(notice.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString() == "Neue E-Mail")
            check(notice.extras.getCharSequence(Notification.EXTRA_TEXT).isNullOrEmpty())
            check(notice.tickerText.isNullOrEmpty())
            check(compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED })
            marker(inst, "Private IDLE alert received $run")
            notice.contentIntent.send()
            device.confirmPin(ui, pin, "Arrival $run")
            find(hasText(folder)).assertIsDisplayed()
            find(hasText(accounts.last().email)).assertIsDisplayed()
            compose.onNodeWithText("First $run").assertDoesNotExist()
            compose.onNodeWithText("Outside $run").assertDoesNotExist()
            val active = monitor.lastActivity as MainActivity
            compose.runOnIdle {
                val session = ViewModelProvider(active)[UiSession::class.java]
                check(session.page == Page.Inbox && session.folder == folder && session.account == accounts.last())
                check(session.selected == null && session.letters.size == 2 && session.letters.none { it.read })
            }
            compose.waitUntil(30_000) { alerts.activeNotifications.none { it.id == 2 } }
            marker(inst, "Alert destination verified $run")
            compose.onNodeWithContentDescription("Konten und Ordner").performClick()
            find(hasText(accounts.first().email) and hasClickAction()).performScrollTo().performClick()
            find(hasText("First $run")).assertIsDisplayed()
            check(compose.runOnUiThread { active.moveTaskToBack(true) })
            compose.waitUntil(120_000) {
                compose.runOnUiThread { active.lifecycle.currentState == Lifecycle.State.CREATED }
            }
            val key = monitorKey(accounts.last(), folder)
            MailAlerts.publish(context, key)
            compose.waitUntil(30_000) { alerts.activeNotifications.any { it.id == 2 } }
            alerts.activeNotifications.single { it.id == 2 }.notification.contentIntent.send()
            val retryWindow = synchronized(MonitorPlan) {
                device.cancelCredential(ui)
                compose.onNodeWithText("First $run").assertDoesNotExist()
                compose.onNodeWithText("Arrival $run").assertDoesNotExist()
                compose.onNodeWithText("Entsperren").performClick()
                val dialog = device.credentialWindow(ui)
                val prior = monitor.lastActivity
                val launch = compose.runOnUiThread { ViewModelProvider(prior as MainActivity)[AlertLaunch::class.java] }
                check(launch.ticket == null && context.getSharedPreferences("mail_actions", 0).contains(key))
                inst.runOnMainSync { prior.recreate() }
                compose.waitUntil(120_000) {
                    compose.runOnUiThread {
                        val next = monitor.lastActivity as? MainActivity
                        next != null && next !== prior && next.lifecycle.currentState.isAtLeast(Lifecycle.State.CREATED) &&
                            ViewModelProvider(next)[AlertLaunch::class.java] === launch
                    }
                }
                dialog
            }
            compose.waitUntil(30_000) {
                !context.getSharedPreferences("mail_actions", 0).contains(key) &&
                    alerts.activeNotifications.none { it.id == 2 }
            }
            device.confirmPin(ui, pin, "First $run", retryWindow)
            compose.runOnIdle {
                val current = ViewModelProvider(monitor.lastActivity as MainActivity)[UiSession::class.java]
                check(current.account == accounts.first() && current.page == Page.Inbox && current.folder == "INBOX")
                check(current.selected == null)
            }
            marker(inst, "Cancelled alert stayed on first account $run")
            compose.onNodeWithContentDescription("Konten und Ordner").performClick()
            find(hasText("Überwachung für alle Konten beenden")).performScrollTo().performClick()
            find(hasText("Mailüberwachung aktivieren")).performScrollTo().assertIsDisplayed()
            compose.waitUntil(90_000) { alerts.activeNotifications.none { it.id in 1..3 } }
            check(!Vault.monitoring(context))
            marker(inst, "Alert monitoring disabled $run")
        } finally {
            try {
                inst.runOnMainSync { monitor.lastActivity?.finish() }
                inst.removeMonitor(monitor)
                if (Vault.accounts(context) == accounts) {
                    setting.restore {
                        MonitorPlan.cancel(context)
                        inst.runOnMainSync { MailMonitor.stop(context) }
                        for (notice in alerts.activeNotifications.filter { it.id in 1..3 }) {
                            alerts.cancel(notice.tag, notice.id)
                        }
                        for (a in accounts) {
                            MonitorPlan.remove(context, a)
                            Offline(context).remove(a)
                            OfflineFlags(context).remove(a)
                        }
                        Vault.replace(context, emptyList())
                    }
                }
                check(Vault.accounts(context).isEmpty())
            } finally {
                SSLContext.setDefault(previous)
            }
        }
    }

    private fun chooseFolder(context: Context, accounts: List<Account>, folder: String) {
        compose.onNodeWithContentDescription("Konten und Ordner").performClick()
        find(hasText(accounts.last().email) and hasClickAction()).performScrollTo().performClick()
        find(hasText(accounts.last().email)).assertIsDisplayed()
        find(hasContentDescription("Konten und Ordner")).performClick()
        find(hasText("Überwachte Ordner (1)")).performScrollTo().performClick()
        find(hasText(folder) and isToggleable()).performScrollTo().assertIsOff().performClick()
        find(hasText("INBOX") and isToggleable()).performScrollTo().assertIsOn().performClick()
        find(hasText("Speichern") and hasAnyAncestor(isDialog())).performClick()
        compose.waitUntil(90_000) { compose.onAllNodes(isDialog()).fetchSemanticsNodes().isEmpty() }
        check(MonitorPlan.folders(context, accounts.last()) == setOf(folder))
        check(MonitorPlan.folders(context, accounts.first()).isEmpty())
        find(hasText(accounts.first().email) and hasClickAction()).performScrollTo().performClick()
    }

    private fun find(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil(120_000) {
            compose.onAllNodes(matcher).fetchSemanticsNodes(atLeastOneRootRequired = false).size == 1
        }
        return compose.onNode(matcher)
    }

    private fun marker(inst: Instrumentation, value: String) {
        inst.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$value\n")
        })
    }
}
