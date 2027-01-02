package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class ManualAccountTest {
    private val existing = Account("first@example.invalid", "sample", "localhost", "localhost")

    private fun build(
        email: String = "  Second@example.invalid  ",
        password: String = "  sample  ",
        imap: String = " localhost ",
        smtp: String = " abc-1.example.invalid ",
        incoming: String = "1",
        outgoing: String = "65535",
        implicitIn: Boolean = true,
        implicitOut: Boolean = false
    ) = manualAccount(listOf(existing), email, password, imap, smtp, incoming, outgoing, implicitIn, implicitOut)

    private fun reject(message: String, action: () -> Unit) {
        assertEquals(message, assertThrows(IllegalArgumentException::class.java) { action() }.message)
    }

    @Test fun distinctLoginPreservesPasswordAndRequiresTlsOnBothTransports() {
        for (incoming in listOf(true, false)) {
            for (outgoing in listOf(true, false)) {
                val account = build(implicitIn = incoming, implicitOut = outgoing)
                assertEquals("Second@example.invalid", account.email)
                assertEquals("  sample  ", account.password)
                assertEquals("localhost", account.imap)
                assertEquals("abc-1.example.invalid", account.smtp)
                assertEquals(1, account.imapPort)
                assertEquals(65535, account.smtpPort)
                assertEquals(incoming, account.imapTls)
                assertEquals(outgoing, account.smtpTls)
                for (protocol in listOf(account.incomingProtocol, account.outgoingProtocol)) {
                    val settings = Mail.settings(protocol)
                    val prefix = "mail.$protocol."
                    assertEquals("true", settings.getProperty(prefix + "ssl.checkserveridentity"))
                    assertEquals(protocol.endsWith("s").toString(), settings.getProperty(prefix + "ssl.enable"))
                    if (!protocol.endsWith("s")) {
                        assertEquals("true", settings.getProperty(prefix + "starttls.enable"))
                        assertEquals("true", settings.getProperty(prefix + "starttls.required"))
                    }
                }
            }
        }
    }

    @Test fun duplicateAndInvalidLoginsGiveOnlyFixedErrors() {
        reject("Dieses Konto existiert bereits.") { build(email = " FIRST@example.invalid ") }
        reject("Adresse und Passwort prüfen.") { build(email = "invalid") }
        reject("Adresse und Passwort prüfen.") { build(password = "") }
    }

    @Test fun portsRequireDecimalDigitsAndHostsRequireCompleteLabels() {
        val message = "Server und Ports prüfen."
        for (port in listOf("", "0", "65536", "99999999999", "+25", "-1", "25 ", "2.5", "１２")) {
            reject(message) { build(incoming = port) }
            reject(message) { build(outgoing = port) }
        }
        for (host in listOf("", "-a", "a-", "a.-b", "a-.b", ".a", "a.", "a..b", "a/b", "a:993",
            "x\r", "\nx", "a\u0000b", "a".repeat(64), List(4) { "a".repeat(63) }.joinToString("."))) {
            reject(message) { build(imap = host) }
            reject(message) { build(smtp = host) }
        }
        assertEquals("x", build(imap = "x", incoming = "00001").imap)
    }
}
