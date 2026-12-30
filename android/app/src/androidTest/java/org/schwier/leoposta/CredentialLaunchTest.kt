package org.schwier.leoposta

import android.app.Instrumentation
import android.app.KeyguardManager
import android.app.Notification
import android.app.NotificationManager
import android.app.UiAutomation
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.os.ParcelFileDescriptor
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.Base64
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class CredentialLaunchTest {
    @get:Rule val compose = createEmptyComposeRule()

    @Test fun oneConfirmationOpensTheRealActivity() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the dedicated Android 10 device runner", args.containsKey("unlockRun"))
        val run = requireNotNull(args.getString("unlockRun"))
        val pin = requireNotNull(args.getString("unlockPin"))
        require(run.matches(Regex("[a-f0-9]{16}")) && pin.matches(Regex("[0-9]{6}")))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        check(Build.VERSION.SDK_INT == 29 && Build.HARDWARE in setOf("ranchu", "goldfish"))
        check(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        check(Vault.accounts(context).isEmpty() && !Vault.monitoring(context)) { "Use a fresh emulator with no accounts" }
        val account = "unlock-$run@example.test"
        val previous = SSLContext.getDefault()
        val monitor = instrumentation.addMonitor(MainActivity::class.java.name, null, false)
        try {
            SSLContext.setDefault(loopback(requireNotNull(args.getString("unlockCert"))))
            val ui = instrumentation.uiAutomation
            val start = Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            context.startActivity(start)
            confirmPin(ui, pin, "Konto hinzufügen")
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

            background(monitor.lastActivity as MainActivity)
            context.startActivity(start)
            cancelCredential(ui)
            message.assertDoesNotExist()
            compose.onNodeWithText("Entsperren").performClick()
            val retryWindow = credentialWindow(ui)
            val prior = monitor.lastActivity
            instrumentation.runOnMainSync { prior.recreate() }
            compose.waitUntil(120_000) {
                compose.runOnUiThread {
                    val next = monitor.lastActivity as? MainActivity
                    next != null && next !== prior && next.lifecycle.currentState.isAtLeast(Lifecycle.State.CREATED)
                }
            }
            confirmPin(ui, pin, "Schreiben", retryWindow)
            compose.waitUntil(180_000) { message.isDisplayed() }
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
                Vault.setMonitoring(context, false)
                MonitorPlan.cancel(context)
                context.stopService(Intent(context, MailMonitor::class.java))
                context.getSystemService(NotificationManager::class.java).cancel(2)
                MonitorPlan.remove(context, saved)
                Vault.replace(context, emptyList())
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
        instrumentation.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nPrivate IDLE notification passed $run\n")
        })
    }

    private fun focusedWindow(ui: UiAutomation): String {
        val window = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand("dumpsys window"))
        return window.bufferedReader().useLines { lines ->
            lines.firstOrNull { "mCurrentFocus=" in it }.orEmpty()
        }
    }

    private fun credentialWindow(ui: UiAutomation): String {
        var window = ""
        compose.waitUntil(240_000) {
            window = focusedWindow(ui)
            "com.android.settings/com.android.settings.password.ConfirmLockPassword" in window
        }
        return window
    }

    private fun cancelCredential(ui: UiAutomation) {
        val dialog = credentialWindow(ui)
        input(ui, "keyevent KEYCODE_BACK")
        ui.waitForIdle(500, 30_000)
        if (focusedWindow(ui) == dialog) input(ui, "keyevent KEYCODE_BACK")
        compose.waitUntil(120_000) {
            val window = focusedWindow(ui)
            check(window == dialog || "ConfirmLockPassword" !in window) { "Android requested a PIN after cancellation" }
            returned(window, "Entsperren")
        }
    }

    private fun confirmPin(ui: UiAutomation, pin: String, expected: String, pending: String? = null) {
        val first = credentialWindow(ui)
        check(pending == null || first == pending) { "Activity recreation replaced the confirmation dialog" }
        require(pin.matches(Regex("[0-9]{6}")))
        input(ui, "text $pin")
        input(ui, "keyevent KEYCODE_ENTER")
        compose.waitUntil(180_000) {
            val window = focusedWindow(ui)
            check(window == first || "ConfirmLockPassword" !in window) { "Android requested the device PIN again" }
            returned(window, expected)
        }
    }

    private fun returned(window: String, expected: String): Boolean {
        if ("org.schwier.leoposta/" !in window) return false
        val roots = compose.onAllNodesWithText(expected).fetchSemanticsNodes(atLeastOneRootRequired = false)
        return roots.isNotEmpty() && compose.onNodeWithText(expected).isDisplayed()
    }

    private fun input(ui: UiAutomation, args: String) {
        val result = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand("input $args"))
        check(result.bufferedReader().use { it.readText().isBlank() }) { "Emulator input failed" }
    }

    private fun fill(label: String, value: String) {
        compose.onAllNodes(hasText(label) and hasSetTextAction()).onFirst()
            .performScrollTo().performTextReplacement(value)
    }

    private fun loopback(encoded: String): SSLContext {
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null, null) }
        val cert = Base64.getUrlDecoder().decode(encoded)
        store.setCertificateEntry("loopback", CertificateFactory.getInstance("X.509").generateCertificate(cert.inputStream()))
        val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        return SSLContext.getInstance("TLS").apply { init(null, trust.trustManagers, null) }
    }
}
