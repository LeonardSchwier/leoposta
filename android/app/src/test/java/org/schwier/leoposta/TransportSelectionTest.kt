package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class TransportSelectionTest {
    private val a = Account("a@example.invalid", "no-secret", "imap.example.invalid", "smtp.example.invalid")

    @Test fun independentlySelectedTransportsUseMatchingOptions() {
        for (incoming in listOf(false, true)) for (outgoing in listOf(false, true)) {
            val account = a.copy(imapTls = incoming, smtpTls = outgoing)
            assertEquals(if (incoming) "imaps" else "imap", account.incomingProtocol)
            assertEquals(if (outgoing) "smtps" else "smtp", account.outgoingProtocol)
            for (p in listOf(account.incomingProtocol, account.outgoingProtocol)) {
                val settings = Mail.settings(p)
                assertEquals(p.endsWith("s").toString(), settings.getProperty("mail.$p.ssl.enable"))
                assertEquals("true", settings.getProperty("mail.$p.ssl.checkserveridentity"))
                if (!p.endsWith("s")) assertEquals("true", settings.getProperty("mail.$p.starttls.required"))
            }
            val decoded = AccountSettings.parse(AccountSettings.export(listOf(account)), allowStartTls = true)
            assertEquals(account.copy(password = ""), decoded.single())
        }
    }

    @Test fun providerSkipsUnsupportedCredentialsAndRetainsNonstandardPorts() {
        val xml = """<clientConfig><emailProvider><domain>example.invalid</domain>
            <incomingServer type="imap"><hostname>legacy.example.invalid</hostname><port>143</port>
            <socketType>STARTTLS</socketType><username>%EMAILLOCALPART%</username></incomingServer>
            <incomingServer type="imap"><hostname>mail.example.invalid</hostname><port>1993</port>
            <socketType>STARTTLS</socketType><username>%EMAILADDRESS%</username></incomingServer>
            <outgoingServer type="smtp"><hostname>smtp.example.invalid</hostname><port>1465</port>
            <socketType>SSL</socketType><authentication>password-cleartext</authentication></outgoingServer>
            </emailProvider></clientConfig>"""
        val account = Provider.parse(a.email, xml)
        assertEquals("mail.example.invalid", account.imap)
        assertEquals(1993, account.imapPort)
        assertEquals(1465, account.smtpPort)
        assertFalse(account.imapTls)
        assertTrue(account.smtpTls)
    }
}
