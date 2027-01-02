package org.schwier.leoposta

import android.app.KeyguardManager
import android.app.UiAutomation
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.Base64
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.SSLContext
import javax.net.ssl.X509TrustManager

internal class TestMonitoring(private val context: android.content.Context) {
    private val prefs = context.getSharedPreferences("alerts", 0)
    private val hadSetting = prefs.contains("enabled")

    init {
        check(!Vault.monitoring(context))
    }

    fun restore(cleanup: () -> Unit = {}) {
        try {
            val edit = prefs.edit()
            if (hadSetting) edit.putBoolean("enabled", false) else edit.remove("enabled")
            check(edit.commit())
            check(!Vault.monitoring(context) && prefs.contains("enabled") == hadSetting)
        } finally {
            cleanup()
        }
    }
}

internal class DeviceCredential(private val compose: ComposeTestRule) {
    fun checkEmulator() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        check(Build.VERSION.SDK_INT == 29 && Build.HARDWARE in setOf("ranchu", "goldfish"))
        check(context.getSystemService(KeyguardManager::class.java).isDeviceSecure)
        check(!Vault.monitoring(context))
    }

    private fun focusedWindow(ui: UiAutomation): String {
        val window = ParcelFileDescriptor.AutoCloseInputStream(ui.executeShellCommand("dumpsys window displays"))
        val matches = window.bufferedReader().useLines { lines ->
            lines.filter { "mCurrentFocus=" in it }.toList()
        }
        return matches.singleOrNull().orEmpty()
    }

    fun credentialWindow(ui: UiAutomation): String {
        var window = ""
        compose.waitUntil(240_000) {
            window = focusedWindow(ui)
            window.trimEnd().endsWith(" com.android.settings/com.android.settings.password.ConfirmLockPassword}")
        }
        return window
    }

    fun cancelCredential(ui: UiAutomation) {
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

    fun confirmPin(ui: UiAutomation, pin: String, expected: String, pending: String? = null) {
        val first = credentialWindow(ui)
        check(pending == null || first == pending) { "Activity recreation replaced the confirmation dialog" }
        require(pin.matches(Regex("[0-9]{6}")))
        check(focusedWindow(ui) == first) { "Android changed the focused credential window" }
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

    fun loopback(encoded: String): SSLContext = SSLContext.getInstance("TLS").apply {
        init(null, arrayOf(loopbackTrust(encoded)), null)
    }

    fun loopbackTrust(encoded: String): X509TrustManager {
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply { load(null, null) }
        val cert = Base64.getUrlDecoder().decode(encoded)
        store.setCertificateEntry("loopback", CertificateFactory.getInstance("X.509").generateCertificate(cert.inputStream()))
        val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        return trust.trustManagers.filterIsInstance<X509TrustManager>().single()
    }
}
