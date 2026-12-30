package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test
import javax.mail.MessagingException

class MailTest {
    @Test fun attachmentUsesDecodedSizeAndSafeName() {
        val raw = """Content-Type: multipart/mixed; boundary=test

--test
Content-Type: application/octet-stream
Content-Disposition: attachment; filename="../../note.txt"
Content-Transfer-Encoding: base64

aGVsbG8=
--test--
"""
        val parsed = Mail.parse(raw.byteInputStream())
        assertEquals("", parsed.text)
        assertEquals("note.txt", parsed.files.single().name)
        assertEquals("hello", parsed.files.single().bytes.decodeToString())
        val output = java.io.ByteArrayOutputStream()
        Mail.writeFile(parsed.files, 0, output)
        assertEquals("hello", output.toString())
        assertThrows(IllegalArgumentException::class.java) { Mail.writeFile(parsed.files, -1, output) }
    }

    @Test fun boundsUploadAndRoundTripsMime() {
        assertThrows(MessagingException::class.java) {
            Mail.upload("large", ByteArray(1048577).inputStream())
        }
        val file = Mail.upload("note\r\n.txt", "hello".byteInputStream())
        assertEquals("note.txt", file.name)
        val message = javax.mail.internet.MimeMessage(javax.mail.Session.getInstance(java.util.Properties()))
        Mail.setBody(message, "body", listOf(file))
        val bytes = java.io.ByteArrayOutputStream()
        message.writeTo(bytes)
        val parsed = Mail.parse(bytes.toByteArray().inputStream())
        assertEquals("body", parsed.text.trim())
        assertEquals("hello", parsed.files.single().bytes.decodeToString())
        val big = Upload("big", ByteArray(600000))
        assertThrows(IllegalArgumentException::class.java) { Mail.setBody(message, "", listOf(big, big)) }
    }

    @Test fun checksMailboxGenerationAcrossUnsignedRange() {
        val key = Mail.identity(0xffffffffL, 0xffffffffL)
        assertEquals(0xffffffffL, Mail.checkedUid(0xffffffffL, key))
        assertThrows(MessagingException::class.java) { Mail.checkedUid(1, key) }
    }

    @Test fun htmlFallbackDiscardsActiveContent() {
        val raw = "Content-Type: text/html\r\n\r\n<p>Hello</p><script>hidden</script><img src='https://example.test'>"
        assertEquals("Hello", Mail.plain(raw.byteInputStream()))
    }

    @Test fun replyPreservesThreadWithoutHeaderInjection() {
        assertEquals(listOf("<old@example.test>", "<new@example.test>"),
            Mail.threadIds("<old@example.test>\r\nBcc: other@example.test", "<new@example.test>"))
    }

    private val account = Account("erika@example.test", "fictional", "imap.example.test", "smtp.example.test")

    @Test fun requiresVerifiedImplicitTls() {
        for (protocol in listOf("imaps", "smtps")) {
            val settings = Mail.settings(protocol)
            assertEquals("true", settings["mail.$protocol.ssl.enable"])
            assertEquals("true", settings["mail.$protocol.ssl.checkserveridentity"])
            for (key in listOf("connectiontimeout", "timeout", "writetimeout")) {
                assertTrue(settings.getProperty("mail.$protocol.$key").toInt() > 0)
            }
        }
        assertFalse(account.toString().contains(account.password))
    }

    @Test fun rejectsInjectedHeadersBeforeConnecting() {
        assertThrows(IllegalArgumentException::class.java) {
            Mail.send(account, "erika@example.test", "hello\r\nBcc: other@example.test", "")
        }
    }

    @Test fun skipsAttachmentsAndHtml() {
        val raw = """Content-Type: multipart/mixed; boundary=test

--test
Content-Type: text/plain
Content-Disposition: attachment

secret
--test
Content-Type: text/html

<img src="https://example.test">
--test
Content-Type: text/plain; charset=UTF-8

hello
--test--
"""
        assertEquals("hello", Mail.plain(raw.byteInputStream()).trim())
    }

    @Test fun rejectsOversizedInput() {
        assertThrows(MessagingException::class.java) {
            Mail.plain("a".repeat(2_100_000).byteInputStream())
        }
    }
}
