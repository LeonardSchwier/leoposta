package org.schwier.leoposta

import android.app.Instrumentation
import android.app.NotificationManager
import android.app.job.JobScheduler
import android.content.Intent
import android.os.Bundle
import androidx.compose.ui.test.*
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class AlertPermissionTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun blockedPermissionDoesNotStartMonitoring() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires a test emulator with notifications disabled", args.containsKey("blockedRun"))
        val run = requireNotNull(args.getString("blockedRun"))
        val pin = requireNotNull(args.getString("blockedPin"))
        require(run.matches(Regex("[a-f0-9]{16}")) && pin.matches(Regex("[0-9]{6}")))
        val inst = InstrumentationRegistry.getInstrumentation()
        val device = DeviceCredential(compose)
        device.checkEmulator()
        val c = inst.targetContext
        val alerts = c.getSystemService(NotificationManager::class.java)
        val jobs = c.getSystemService(JobScheduler::class.java)
        fun inactive() = !Vault.monitoring(c) && !c.allowedMail() &&
            alerts.activeNotifications.none { it.id in 1..3 } &&
            jobs.allPendingJobs.none { it.service.className == MailCatchUp::class.java.name }
        check(Vault.accounts(c).isEmpty() && inactive())
        val account = Account("blocked-$run@example.test", "pass", "localhost", "localhost", 1, 1)
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            Vault.replace(c, listOf(account))
            c.startActivity(Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            device.confirmPin(inst.uiAutomation, pin, account.email)
            compose.onNodeWithContentDescription("Konten und Ordner").performClick()
            val enable = compose.onNodeWithText("Mailüberwachung aktivieren")
            compose.waitUntil(90_000) { enable.isDisplayed() }
            enable.performScrollTo().performClick()
            compose.waitForIdle()
            check(inactive())
            compose.onNodeWithText("Überwachung für alle Konten beenden").assertDoesNotExist()
            enable.performScrollTo().assertIsDisplayed()
            compose.onNodeWithText("Benachrichtigungen in den Einstellungen zulassen")
                .performScrollTo().assertIsDisplayed().assertHasClickAction()
            inst.sendStatus(0, Bundle().apply {
                putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nBlocked notifications verified $run\n")
            })
        } finally {
            inst.runOnMainSync { monitor.lastActivity?.finish() }
            inst.removeMonitor(monitor)
            if (Vault.accounts(c) == listOf(account)) {
                Vault.setMonitoring(c, false)
                MonitorPlan.cancel(c)
                c.stopService(Intent(c, MailMonitor::class.java))
                MonitorPlan.remove(c, account)
                Offline(c).remove(account)
                OfflineFlags(c).remove(account)
                Vault.replace(c, emptyList())
            }
        }
    }
}
