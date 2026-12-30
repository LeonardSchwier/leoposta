package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test
import javax.mail.Message
import javax.mail.Session
import javax.mail.internet.MimeMessage

class ComposeFieldsTest {
    @Test fun envelopeDeduplicatesAcrossFieldsAndKeepsBlindAddressesOffWire() {
        val people = requireNotNull(recipients("Joe <joe@example.test>; a@example.test",
            "A@example.test, b@example.test", "secret@example.test, B@example.test"))
        val message = MimeMessage(Session.getInstance(java.util.Properties()))
        val envelope = people.applyTo(message)
        assertEquals(listOf("joe@example.test", "a@example.test", "b@example.test", "secret@example.test"),
            envelope.map { it.address })
        assertEquals("b@example.test", message.getRecipients(Message.RecipientType.CC).single().toString())
        assertNull(message.getRecipients(Message.RecipientType.BCC))
        assertFalse(message.allRecipients.any { it.toString().contains("secret") })
    }

    @Test fun malformedHeadersDoNotProducePartialDelivery() {
        assertNull(recipients("a@example.test", "b@example.test\r\nBcc: extra@example.test", ""))
        assertNull(recipients("a@example.test", "broken", ""))
        assertNull(recipients("", "", ""))
        assertNotNull(recipients("", "", "private@example.test"))
    }

    @Test fun replyAllExcludesOwnAccountAndHonorsReplyTo() {
        val parent = Letter(19, "source@example.test", "Hello", 0, true, false,
            "team@example.test", "me@example.test, colleague@example.test",
            "colleague@example.test, copy@example.test, team@example.test")
        val reply = replyRecipients(parent, "me@example.test", true)
        assertEquals("team@example.test, colleague@example.test", reply.first)
        assertEquals("copy@example.test", reply.second)
        assertEquals("team@example.test", replyRecipients(parent, "me@example.test", false).first)
    }

    @Test fun forwardIncludesBodyAndSignatureAndDoesNotNestPrefixes() {
        val parent = Letter(12, "friend@example.test", "Fwd: Plans", 0, true, false)
        val fields = composeFields("me@example.test", parent, "Old body", "Regards", false, true)
        assertEquals("", fields.to)
        assertEquals("Fwd: Plans", fields.subject)
        assertTrue(fields.body.contains("Old body"))
        assertTrue(fields.body.contains("friend@example.test"))
        assertTrue(fields.body.contains("-- \nRegards"))
        val reply = composeFields("me@example.test", parent, "line 1\nline 2", "", false, false)
        assertTrue(reply.body.contains("> line 1\n> line 2"))
    }

    @Test fun anUncertainDraftBlocksImportsButAllowsReaderDownloads() {
        assertTrue(Page.Reader.allowsDocument(uncertain = true))
        assertFalse(Page.Write.allowsDocument(uncertain = true))
        assertTrue(Page.Write.allowsDocument(uncertain = false))
    }
}
