package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.Base64
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class NativeDeliveryTest {
    @get:Rule val compose = createComposeRule()

    @Test fun sendThroughTheMailStack() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Run android/integration/native-ui.sh with an isolated emulator", args.containsKey("deliveryRun"))
        val run = requireNotNull(args.getString("deliveryRun"))
        require(run.matches(Regex("[a-f0-9]{16}")))
        val cert = Base64.getUrlDecoder().decode(requireNotNull(args.getString("deliveryCert")))
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        check(Vault.accounts(context).isEmpty()) { "Use a fresh emulator with no accounts" }
        val account = Account("writer-$run@example.test", "pass", "localhost", "localhost", 19894, 19466)
        val previous = SSLContext.getDefault()
        try {
            SSLContext.setDefault(testContext(cert))
            Vault.replace(context, listOf(account))
            val saved = Vault.accounts(context)
            compose.setContent { Leoposta(saved, {}, {}, false, {}) }
            val write = compose.onNodeWithText("Schreiben")
            compose.waitUntil(90_000) { write.isDisplayed() }
            compose.waitUntil(90_000) { compose.onAllNodes(hasContentDescription("Aktualisieren") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
            write.performClick()
            val delayed = compose.onNode(isToggleable() and hasText("Versand 30 Sekunden zurückhalten"))
            delayed.performScrollTo().assertIsOn().performClick().assertIsOff()
            fill("An", "recipient-$run@example.test")
            fill("Betreff", "Native delivery $run")
            fill("Nachricht", "Written in Compose $run")
            compose.onNodeWithText("Senden").assertIsEnabled().performClick()
            val outcomes = listOf("Nachricht gesendet", "Gesendet, aber die Kopie fehlt.", "Versand unklar. Bitte „Gesendet“ prüfen.",
                "Versand gestoppt. Entwurf konnte nicht gesichert werden.")
            compose.waitUntil(180_000) {
                val shown = outcomes.firstOrNull { compose.onNodeWithText(it).isDisplayed() }
                check(shown == null || shown == outcomes.first()) { shown.orEmpty() }
                shown != null
            }
            write.assertIsDisplayed()
        } finally {
            SSLContext.setDefault(previous)
            DraftStore(context).delete(account)
            Vault.replace(context, emptyList())
        }
    }

    private fun fill(label: String, value: String) {
        compose.onNode(hasText(label) and hasSetTextAction()).performScrollTo().performTextReplacement(value)
    }

    private fun testContext(cert: ByteArray): SSLContext {
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null, null)
            setCertificateEntry("loopback", CertificateFactory.getInstance("X.509").generateCertificate(cert.inputStream()))
        }
        val trust = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        return SSLContext.getInstance("TLS").apply { init(null, trust.trustManagers, null) }
    }
}
