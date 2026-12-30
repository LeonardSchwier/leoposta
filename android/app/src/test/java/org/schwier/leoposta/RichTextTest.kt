package org.schwier.leoposta

import java.io.ByteArrayOutputStream
import java.util.Properties
import javax.mail.Multipart
import javax.mail.Session
import javax.mail.internet.MimeMessage
import org.junit.Assert.*
import org.junit.Test

class RichTextTest {
    private fun roundTrip(body: String, rich: Boolean, files: List<Upload> = emptyList()): MimeMessage {
        val session = Session.getInstance(Properties())
        val message = MimeMessage(session)
        Mail.setBody(message, body, files, rich)
        val out = ByteArrayOutputStream()
        message.writeTo(out)
        return MimeMessage(session, out.toByteArray().inputStream())
    }

    @Test fun formattingIsOptInAndOriginalTextRemainsAvailable() {
        val source = "Hello **World**\n\n- Grüße\n- *Two*"
        assertTrue(roundTrip(source, false).isMimeType("text/plain"))
        val mail = roundTrip(source, true)
        assertTrue(mail.isMimeType("multipart/alternative"))
        val alternatives = mail.content as Multipart
        assertEquals(2, alternatives.count)
        assertTrue(alternatives.getBodyPart(0).isMimeType("text/plain"))
        assertEquals(source, (alternatives.getBodyPart(0).content as String).replace("\r\n", "\n").trimEnd())
        assertTrue(alternatives.getBodyPart(1).isMimeType("text/html"))
        val html = alternatives.getBodyPart(1).content as String
        assertTrue(html.contains("<strong>World</strong>"))
        assertTrue(html.contains("<li>Grüße</li>"))
        assertTrue(html.contains("<em>Two</em>"))
    }

    @Test fun richContentIsNestedBeforeFilesAndDoesNotInterpretRawTags() {
        val body = "**<img src=x>** & `*literal*`\n# Titel"
        val mail = roundTrip(body, true, listOf(Upload("sample.txt", byteArrayOf(9))))
        assertTrue(mail.isMimeType("multipart/mixed"))
        val parts = mail.content as Multipart
        assertEquals("sample.txt", parts.getBodyPart(1).fileName)
        assertTrue(parts.getBodyPart(0).isMimeType("multipart/alternative"))
        val html = ((parts.getBodyPart(0).content as Multipart).getBodyPart(1).content as String)
        assertFalse(html.contains("<img"))
        assertTrue(html.contains("&lt;img src=x&gt;"))
        assertTrue(html.contains("&amp;"))
        assertTrue(html.contains("<code>*literal*</code>"))
        assertTrue(html.contains("<h2>Titel</h2>"))
    }

    @Test fun protectedBodiesBypassFormatting() {
        val block = "-----BEGIN PGP MESSAGE-----\n\nfictional\n-----END PGP MESSAGE-----"
        assertTrue(roundTrip(block, true).isMimeType("text/plain"))
    }
}
