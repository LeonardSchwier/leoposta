package org.schwier.leoposta

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.AccessibilityServiceInfo
import android.app.Instrumentation
import android.app.NotificationManager
import android.app.job.JobScheduler
import android.content.Intent
import android.content.SharedPreferences
import android.os.Bundle
import android.provider.Settings
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.test.*
import androidx.test.platform.app.InstrumentationRegistry
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class AlertPermissionTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun blockedPermissionDoesNotStartMonitoring() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires a disposable test emulator", args.containsKey("blockedRun"))
        val run = requireNotNull(args.getString("blockedRun"))
        val pin = requireNotNull(args.getString("blockedPin"))
        require(run.matches(Regex("[a-f0-9]{16}")) && pin.matches(Regex("[0-9]{6}")))
        val inst = InstrumentationRegistry.getInstrumentation()
        val device = DeviceCredential(compose)
        device.checkEmulator()
        val c = inst.targetContext
        val setting = TestMonitoring(c)
        val alerts = c.getSystemService(NotificationManager::class.java)
        val jobs = c.getSystemService(JobScheduler::class.java)
        fun inactive() = !Vault.monitoring(c) && !c.allowedMail() &&
            alerts.activeNotifications.none { it.id in 1..3 } &&
            jobs.allPendingJobs.none { it.service.className == MailCatchUp::class.java.name }
        check(c.packageName == "org.schwier.leoposta" && Vault.accounts(c).isEmpty())
        check(c.allowedMail() && alerts.areNotificationsEnabled())
        val ui = inst.uiAutomation
        val initialFlags = ui.serviceInfo.flags
        fun notifications(enabled: Boolean) {
            check(alerts.areNotificationsEnabled() != enabled)
            if (!enabled) {
                device.checkEmulator()
                check(Vault.accounts(c).isEmpty())
            }
            val settings = "com.android.settings"
            val app = c.applicationInfo.loadLabel(c.packageManager).toString()
            c.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).setPackage(settings)
                .putExtra(Settings.EXTRA_APP_PACKAGE, c.packageName).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            compose.waitUntil(90_000) {
                val root = ui.rootInActiveWindow ?: return@waitUntil false
                if (root.packageName?.toString() != settings) return@waitUntil false
                fun view(id: String) = root.findAccessibilityNodeInfosByViewId("$settings:id/$id")
                    .singleOrNull { it.isVisibleToUser }
                if (view("entity_header_title")?.text?.toString() != app) return@waitUntil false
                val toggle = view("switch_widget") ?: return@waitUntil false
                val bar = toggle.parent ?: return@waitUntil false
                if (bar.viewIdResourceName != "$settings:id/switch_bar" || !bar.isClickable || !bar.isEnabled)
                    return@waitUntil false
                check(toggle.isCheckable && toggle.isChecked != enabled && toggle.isEnabled)
                check(bar.performAction(AccessibilityNodeInfo.ACTION_CLICK))
                true
            }
            compose.waitUntil(90_000) { alerts.areNotificationsEnabled() == enabled }
            check(ui.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK))
            compose.waitUntil(90_000) {
                val next = ui.rootInActiveWindow?.packageName?.toString()
                next != null && next != settings
            }
        }
        try {
            ui.serviceInfo = ui.serviceInfo.apply { flags = initialFlags or AccessibilityServiceInfo.FLAG_REPORT_VIEW_IDS }
            notifications(false)
            check(Vault.accounts(c).isEmpty() && inactive())
            val account = Account("blocked-$run@example.test", "pass", "localhost", "localhost", 1, 1)
            val enabledOnce = AtomicBoolean()
            val prefs = c.getSharedPreferences("alerts", 0)
            val changes = SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
                if (Vault.monitoring(c)) enabledOnce.set(true)
            }
            val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
            try {
                prefs.registerOnSharedPreferenceChangeListener(changes)
                Vault.replace(c, listOf(account))
                c.startActivity(Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                device.confirmPin(inst.uiAutomation, pin, account.email)
                compose.onNodeWithContentDescription("Konten und Ordner").performClick()
                val enable = compose.onNodeWithText("Mailüberwachung aktivieren")
                compose.waitUntil(90_000) { enable.isDisplayed() }
                enable.performScrollTo().performClick()
                compose.waitForIdle()
                check(inactive() && !enabledOnce.get())
                compose.onNodeWithText("Überwachung für alle Konten beenden").assertDoesNotExist()
                enable.performScrollTo().assertIsDisplayed()
                compose.onNodeWithText("Benachrichtigungen in den Einstellungen zulassen")
                    .performScrollTo().assertIsDisplayed().assertHasClickAction()
                inst.sendStatus(0, Bundle().apply {
                    putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nBlocked notifications verified $run\n")
                })
            } finally {
                try {
                    prefs.unregisterOnSharedPreferenceChangeListener(changes)
                    inst.runOnMainSync { monitor.lastActivity?.finish() }
                    inst.removeMonitor(monitor)
                    if (!alerts.areNotificationsEnabled()) notifications(true)
                } finally {
                    if (Vault.accounts(c) == listOf(account)) {
                        setting.restore {
                            MonitorPlan.cancel(c)
                            inst.runOnMainSync { MailMonitor.stop(c) }
                            MonitorPlan.remove(c, account)
                            Offline(c).remove(account)
                            OfflineFlags(c).remove(account)
                            Vault.replace(c, emptyList())
                        }
                    }
                }
            }
        } finally {
            try {
                if (!alerts.areNotificationsEnabled()) notifications(true)
            } finally {
                ui.serviceInfo = ui.serviceInfo.apply { flags = initialFlags }
            }
        }
        check(alerts.areNotificationsEnabled() && c.allowedMail() && Vault.accounts(c).isEmpty())
        inst.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nNotifications restored $run\n")
        })
    }
}
