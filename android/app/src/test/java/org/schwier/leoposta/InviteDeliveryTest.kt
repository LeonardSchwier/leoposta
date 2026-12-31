package org.schwier.leoposta

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.time.Instant
import java.util.Properties
import javax.mail.Message
import javax.mail.Multipart
import javax.mail.Session
import javax.mail.internet.ContentType
import javax.mail.internet.MimeMessage
import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class InviteDeliveryTest {
    private val source = testOrigin()
    private fun meeting(raw: String = inviteFixture()) =
        requireNotNull(Mail.parse(inviteMail(raw).inputStream(), source).offers?.invitation)
    private val now = Instant.parse("2027-01-03T10:11:12Z")
    private val account = Account("guest@example.test", "pass", "imap.example.test", "smtp.example.test")

    @Test fun outboundContainsOneAddressOneCalendarAndNoCopiedMessageParts() {
        val session = Session.getInstance(Properties())
        for (answer in InviteAnswer.entries) {
            val reply = meeting().reply(answer, now)
            val message = Mail.invitationMessage(session, account, reply)
            val output = ByteArrayOutputStream()
            message.writeTo(output)
            val parsed = MimeMessage(session, output.toByteArray().inputStream())
            assertEquals("guest@example.test", parsed.from.single().toString())
            assertEquals("host@example.test", parsed.allRecipients.single().toString())
            assertNull(parsed.getRecipients(Message.RecipientType.CC))
            assertNull(parsed.getRecipients(Message.RecipientType.BCC))
            assertTrue(parsed.subject.startsWith(answer.subject))
            assertTrue(parsed.isMimeType("multipart/alternative"))
            val content = parsed.content as Multipart
            assertEquals(2, content.count)
            assertTrue(content.getBodyPart(0).isMimeType("text/plain"))
            val calendar = content.getBodyPart(1)
            assertTrue(calendar.isMimeType("text/calendar"))
            val type = ContentType(calendar.contentType)
            assertEquals("REPLY", type.getParameter("method"))
            assertTrue(type.getParameter("charset").equals("UTF-8", true))
            assertEquals(reply.calendar, calendar.inputStream.use { it.readBytes().decodeToString() })
            assertFalse(parsed.getHeader("To", " ").contains("other@"))
            assertThrows(IllegalArgumentException::class.java) {
                Mail.invitationMessage(session, account.copy(email = "other@example.test"), reply)
            }
        }
    }

    private var data: String? = null
    private fun receipts() = InviteHistory({ data }, { data = it })

    @Test fun uncertainReplySurvivesReopeningAndOnlyAnExplicitReviewCanClearIt() {
        val event = meeting()
        val outbox = receipts()
        var attempts = 0
        assertThrows(IOException::class.java) {
            outbox.send(event, InviteAnswer.ACCEPTED, null, now, {}) {
                attempts++
                assertEquals(InviteStatus.Pending, receipts().find(event)?.status)
                throw IOException()
            }
        }
        val pending = requireNotNull(receipts().find(event))
        assertEquals(InviteStatus.Pending, pending.status)
        assertFalse(requireNotNull(data).contains("planning", true))
        assertFalse(requireNotNull(data).contains("host@"))
        assertThrows(IllegalStateException::class.java) {
            receipts().send(event, InviteAnswer.ACCEPTED, pending, now, {}) { attempts++; true }
        }
        val update = meeting(inviteFixture { it.replace("SEQUENCE:2", "SEQUENCE:3") })
        assertEquals(pending, receipts().find(update))
        assertThrows(IllegalStateException::class.java) {
            receipts().send(update, InviteAnswer.DECLINED, pending, now, {}) { attempts++; true }
        }
        receipts().review(event, pending, true)
        val sent = requireNotNull(receipts().find(event))
        assertEquals(InviteStatus.Sent, sent.status)
        assertFalse(sent.allows(event, InviteAnswer.ACCEPTED))
        assertTrue(sent.allows(event, InviteAnswer.TENTATIVE))
        assertThrows(IllegalStateException::class.java) { receipts().review(event, pending, false) }
        assertThrows(IllegalStateException::class.java) {
            receipts().send(event, InviteAnswer.DECLINED, pending, now, {}) { attempts++; false }
        }
        assertEquals(1, attempts)
        val changed = receipts().send(event, InviteAnswer.TENTATIVE, sent, now, {}) { attempts++; false }
        assertEquals(InviteStatus.Unfiled, changed.status)
        assertEquals(changed, receipts().find(event))
        assertFalse(changed.allows(event, InviteAnswer.TENTATIVE))
        assertTrue(changed.allows(update, InviteAnswer.TENTATIVE))
        assertEquals(2, attempts)
    }

    @Test fun revocationFailedPersistenceAndInvalidReceiptsNeverTriggerDelivery() {
        var attempts = 0
        val event = meeting()
        val denied = InviteHistory({ null }, { throw IOException() })
        assertThrows(IOException::class.java) {
            denied.send(event, InviteAnswer.ACCEPTED, null, now, {}) { attempts++; true }
        }
        assertThrows(CancellationException::class.java) {
            receipts().send(event, InviteAnswer.ACCEPTED, null, now, { throw CancellationException() }) { attempts++; true }
        }
        assertNull(data)
        var calls = 0
        assertThrows(CancellationException::class.java) {
            receipts().send(event, InviteAnswer.ACCEPTED, null, now, {
                if (++calls == 2) throw CancellationException()
            }) { attempts++; true }
        }
        val unseen = requireNotNull(receipts().find(event))
        assertEquals(InviteStatus.Pending, unseen.status)
        receipts().review(event, unseen, false)
        assertNull(receipts().find(event))
        for (broken in listOf("", "not valid", "[]", "[1,[]] trailing", "[1,[[1]]]", "x".repeat(131073))) {
            data = broken
            assertThrows(Exception::class.java) {
                receipts().send(event, InviteAnswer.TENTATIVE, null, now, {}) { attempts++; true }
            }
        }
        assertEquals(0, attempts)
    }

    @Test fun anUncertainReplyMustBeReviewedAgainstTheExactInvitationVersion() {
        val original = meeting()
        assertThrows(IOException::class.java) {
            receipts().send(original, InviteAnswer.DECLINED, null, now, {}) { throw IOException() }
        }
        val pending = requireNotNull(receipts().find(original))
        for (replacement in listOf(
            inviteFixture { it.replace("Weekly planning", "Different title") },
            inviteFixture { it.replace("20270102T090000Z", "20270103T090000Z") },
            inviteFixture { it.replace("SEQUENCE:2", "SEQUENCE:3") },
            inviteFixture { it.replace("Room 4", "Room 5") }
        )) {
            val changed = meeting(replacement)
            assertEquals(pending, receipts().find(changed))
            assertThrows(IllegalStateException::class.java) { receipts().review(changed, pending, false) }
            assertThrows(IllegalStateException::class.java) { receipts().review(changed, pending, true) }
        }
        receipts().review(original, pending, true)
        assertEquals(InviteStatus.Sent, receipts().find(original)?.status)
        assertFalse(requireNotNull(data).contains("planning", true))
    }

    @Test fun aNewerChoiceCannotBeUndoneByOlderMailOrByReviewingDuringSend() {
        val original = meeting()
        val update = meeting(inviteFixture { it.replace("SEQUENCE:2", "SEQUENCE:4") })
        val result = receipts().send(update, InviteAnswer.DECLINED, null, now, {}) {
            val current = requireNotNull(receipts().find(original))
            assertThrows(IllegalStateException::class.java) { receipts().review(original, current, false) }
            true
        }
        assertFalse(result.allows(original, InviteAnswer.ACCEPTED))
        assertThrows(IllegalStateException::class.java) {
            receipts().send(original, InviteAnswer.ACCEPTED, result, now, {}) { error("Stale reply") }
        }
        assertEquals(result, receipts().find(original))
    }
}
