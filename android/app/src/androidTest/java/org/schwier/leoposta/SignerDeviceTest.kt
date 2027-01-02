package org.schwier.leoposta

import android.content.Intent
import androidx.compose.ui.test.*
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Base64
import javax.net.ssl.SSLContext
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.pgpainless.PGPainless

class SignerDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var fixture: DeviceDav
    private lateinit var account: Account
    private lateinit var session: UiSession

    @Test fun signingKeyIsSeparateFromTheAuthorAndTheTrustedIssuer() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated signature display runner", args.containsKey("signersRun"))
        fixture = DeviceDav(compose, "signers")
        fixture.device.checkEmulator()
        val key = requireNotNull(args.getString("signersPublic"))
        require(key.length in 1..8192)
        val fingerprint = requireNotNull(args.getString("signersFingerprint"))
        require(fingerprint.matches(Regex("[A-F0-9]{40}")))
        val certificate = checkNotNull(PGPainless.readKeyRing().publicKeyRing(Base64.getUrlDecoder().decode(key)))
        check(PgpText.fingerprint(certificate) == fingerprint)
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = fixture.context
        account = Account("signers-${fixture.run}@example.test", "pass", "localhost", "localhost", 19978, 1)
        check(Vault.accounts(context).isEmpty())
        val keys = PgpKeys(context)
        val old = SSLContext.getDefault()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            SSLContext.setDefault(fixture.tls)
            Vault.replace(context, listOf(account))
            keys.save(account, certificate)
            context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            fixture.device.confirmPin(fixture.ui, fixture.pin, account.email)
            val activity = monitor.lastActivity as MainActivity
            session = compose.runOnIdle { ViewModelProvider(activity)[UiSession::class.java] }
            listOf("Adresse stimmt überein", "Absenderadresse weicht ab", "Absenderadresse nicht eindeutig")
                .forEachIndexed { index, expected -> signedText(index, expected, fingerprint) }
            read("External issuer")
            fixture.shown(hasText("S/MIME · Signatur ungeprüft"))
            fixture.shown(hasText("Widerruf ungeprüft", substring = true))
            fixture.click("Absender und Signatur prüfen")
            fixture.shown(hasText("Signatur oder Absender konnte nicht bestätigt werden."))
            compose.onNode(hasText("Trust requires this issuer", substring = true)).assertDoesNotExist()
            compose.onNode(hasText("Example Signing Root", substring = true)).assertDoesNotExist()
            requireEmptyOutbox(context, account)
            check(Vault.accounts(context) == listOf(account) && keys.secret(account) == null)
        } finally {
            SSLContext.setDefault(old)
            try {
                inst.runOnMainSync { monitor.lastActivity?.finish() }
                inst.removeMonitor(monitor)
            } finally {
                if (Vault.accounts(context) == listOf(account)) {
                    keys.delete(account)
                    Offline(context).remove(account)
                    OfflineFlags(context).remove(account)
                    Vault.replace(context, emptyList())
                }
            }
        }
        check(Vault.accounts(context).isEmpty())
        fixture.marker("Verified signature display")
    }

    private fun ready(page: Page) {
        compose.waitUntil(180_000) {
            compose.runOnUiThread {
                session.account == account && session.page == page && !session.busy && !session.restoring
            }
        }
    }

    private fun read(subject: String) {
        ready(Page.Inbox)
        val row = hasText(subject) and hasClickAction()
        fixture.shown(hasScrollToIndexAction()).performScrollToNode(row)
        fixture.shown(row).performClick()
        ready(Page.Reader)
    }

    private fun signedText(index: Int, expected: String, fingerprint: String) {
        read("Mailbox case $index")
        if (index == 0) {
            fixture.click("Anhänge anzeigen")
            fixture.shown(hasText("unsigned-note.txt") and hasClickAction())
            val outside = compose.runOnIdle { checkNotNull(session.parsed).files.single() }
            assertEquals("Outside the signed text", outside.bytes.decodeToString().trimEnd())
        }
        fixture.click("OpenPGP prüfen und öffnen")
        fixture.click("Prüfen")
        val label = hasText(expected, substring = true) and hasText(fingerprint, substring = true)
        fixture.shown(label).assert(hasText("alice@example.test", substring = true))
            .assert(hasText("Betreff, Datum und Empfänger", substring = true))
            .assert(hasText("Fingerabdruck unabhängig prüfen", substring = true))
        if (index > 0) compose.onNode(hasText("Adresse stimmt überein", substring = true)).assertDoesNotExist()
        fixture.shown(hasText("Signed text $index") and hasAnyAncestor(isDialog()))
        if (index == 0) {
            compose.onNode(label).assert(hasText("Anhänge sind nicht erfasst", substring = true))
            compose.onNode(hasText("unsigned-note.txt") and hasAnyAncestor(isDialog())).assertDoesNotExist()
            compose.onNode(hasText("Outside the signed text", substring = true) and hasAnyAncestor(isDialog())).assertDoesNotExist()
        }
        fixture.click("Schließen")
        compose.onNodeWithText("Signed text $index").assertDoesNotExist()
        fixture.shown(hasContentDescription("Zurück") and hasClickAction()).performClick()
        ready(Page.Inbox)
    }
}
