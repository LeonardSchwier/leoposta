package org.schwier.leoposta

import android.app.NotificationManager
import android.app.PendingIntent
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

class AlertStorageTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun alertTicketsAreSingleUseAndRemovedWithTheirFolder() {
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        DeviceCredential(compose).checkEmulator()
        val setting = TestMonitoring(c)
        val manager = c.getSystemService(NotificationManager::class.java)
        val a = Account("alert@example.test", "fictional", "imap.example.test", "smtp.example.test")
        val b = a.copy(email = "other@example.test")
        val accounts = listOf(a, b)
        val folder = "Private folder"
        val first = monitorKey(a, folder)
        val second = monitorKey(b, "INBOX")
        val prefs = c.getSharedPreferences("mail_actions", 0)
        fun record(id: String) = requireNotNull(AlertRecord.parse(prefs.all[id]))
        fun active() = manager.activeNotifications.filter { it.id == 2 }
        fun awaitTags(vararg tags: String) {
            compose.waitUntil(30_000) { active().map { it.tag }.toSet() == tags.toSet() }
        }
        check(Vault.accounts(c).isEmpty() && prefs.all.isEmpty() && active().isEmpty() && c.allowedMail())
        try {
            Vault.replace(c, accounts)
            MonitorPlan.save(c, a, setOf(folder, "INBOX"))
            Vault.setMonitoring(c, true)
            MailAlerts.publish(c, first)
            val original = record(first)
            awaitTags(original.tag)
            val action = active().single().notification.contentIntent
            MailAlerts.publish(c, first)
            val updated = record(first)
            assertEquals(original.tag, updated.tag)
            assertNotEquals(original.ticket, updated.ticket)
            MailAlerts.dismiss(c, original.ticket)
            assertEquals(updated.ticket, record(first).ticket)
            assertNull(MailAlerts.consume(c, original.ticket, accounts))
            assertThrows(PendingIntent.CanceledException::class.java) { action.send() }
            MailAlerts.publish(c, second)
            val other = record(second)
            assertNotEquals(updated.tag, other.tag)
            awaitTags(updated.tag, other.tag)
            assertEquals(setOf(first, second), prefs.all.keys)
            assertTrue(prefs.all.values.all { AlertRecord.parse(it) != null })
            val target = MailAlerts.consume(c, updated.ticket, accounts)
            assertEquals(a, target?.account)
            assertEquals(folder, target?.folder)
            assertNull(MailAlerts.consume(c, updated.ticket, accounts))
            awaitTags(other.tag)
            MailAlerts.publish(c, first)
            val removed = record(first)
            MonitorPlan.save(c, a, setOf("INBOX"))
            assertNull(MailAlerts.consume(c, removed.ticket, accounts))
            awaitTags(other.tag)
            val earlier = MonitorPlan.selection(c, b)
            MonitorPlan.save(c, b, earlier.folders)
            assertFalse(MonitorPlan.pause(c, b, earlier) { error("stale login") })
            val current = MonitorPlan.selection(c, b)
            assertFalse(MonitorPlan.pause(c, b, current) { false })
            assertFalse(MonitorPlan.paused(c, b))
            assertEquals(other.ticket, record(second).ticket)
            awaitTags(other.tag)
            assertTrue(MonitorPlan.pause(c, b, current) { it(); true })
            assertTrue(MonitorPlan.paused(c, b))
            assertTrue(prefs.all.isEmpty())
            awaitTags()
            MonitorPlan.save(c, b, setOf("INBOX"))
            MailAlerts.publish(c, second)
            MonitorPlan.remove(c, b)
            assertTrue(prefs.all.isEmpty())
            MailAlerts.publish(c, monitorKey(a, "INBOX"))
            Vault.setMonitoring(c, false)
            MonitorPlan.cancel(c)
            assertTrue(prefs.all.isEmpty())
            awaitTags()
        } finally {
            setting.restore {
                MonitorPlan.cancel(c)
                for (account in accounts) MonitorPlan.remove(c, account)
                if (Vault.accounts(c) == accounts) Vault.replace(c, emptyList())
            }
        }
    }
}
