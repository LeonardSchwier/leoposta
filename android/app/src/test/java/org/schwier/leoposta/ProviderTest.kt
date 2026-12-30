package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class ProviderTest {
    private val xml = """<clientConfig><emailProvider><domain>example.test</domain>
        <incomingServer type="imap"><hostname>imap.example.test</hostname><port>993</port><socketType>SSL</socketType></incomingServer>
        <outgoingServer type="smtp"><hostname>smtp.example.test</hostname><port>587</port><socketType>STARTTLS</socketType></outgoingServer>
        </emailProvider></clientConfig>"""
    @Test fun lookupUsesOnlyDomainAndRequiresMatchingSecureSettings() {
        val email = "test@example.test"
        assertEquals("example.test", Provider.domain(email))
        val found = Provider.parse(email, xml)
        assertTrue(found.imapTls)
        assertFalse(found.smtpTls)
        assertEquals("", found.password)
        assertEquals(587, found.smtpPort)
        for (invalid in listOf(xml.replace("STARTTLS", "plain"), xml.replace("imap.example", "user@imap.example"),
            xml.replace("587", "65536"), xml.replace("<domain>example","<domain>foreign"), "<!DOCTYPE foo>" + xml)) {
            assertThrows(IllegalArgumentException::class.java) { Provider.parse(email, invalid) }
        }
    }

    @Test fun upgradeIsMandatoryBeforeAuthentication() {
        for (protocol in listOf("imap", "smtp")) {
            val options = Mail.settings(protocol)
            for (key in listOf("starttls.enable", "starttls.required", "ssl.checkserveridentity")) {
                assertEquals("true", options["mail.$protocol.$key"])
            }
            assertNull(options["mail.$protocol.ssl.trust"])
        }
    }

    @Test fun inlineMimeIsScopedToCurrentMessage() {
        val data = "Content-Type: multipart/related; boundary=test\r\n\r\n--test\r\nContent-Type: text/html\r\n\r\n<img src='cid:id'>\r\n--test\r\nContent-Type: image/png\r\nContent-ID: <id>\r\n\r\nabc\r\n--test--"
        val mail = Mail.parse(data.byteInputStream())
        assertEquals(0, mail.inlineIds["id"])
        assertTrue(Mail.parse("Subject: test\r\n\r\ntext".byteInputStream()).inlineIds.isEmpty())
    }
}
