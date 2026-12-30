package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class ReplyIdentityRegressionTest {
    private val email = "primary@example.invalid"
    private val profile = Senders(email, "Test", "Shop <shop@example.invalid>", "mail.example.invalid")
    private val letter = Letter(12, "friend@another.invalid", "", 0, true, false,
        to = "SHOP@example.invalid, primary@example.invalid, colleague@another.invalid",
        cc = "shop@example.invalid, COLLEAGUE@another.invalid, friend@another.invalid")

    @Test fun replyAllDeduplicatesPrimaryAliasAndOtherRecipients() {
        val (to, cc) = replyRecipients(letter, email, true, profile)
        assertEquals("friend@another.invalid, colleague@another.invalid", to)
        assertTrue(cc.isEmpty())
    }

    @Test fun sentAliasReplyReturnsToOriginalRecipient() {
        val sent = letter.copy(from = "Shop <shop@example.invalid>", replyTo = "shop@example.invalid",
            to = "customer@another.invalid", cc = "")
        assertEquals("customer@another.invalid" to "", replyRecipients(sent, email, false, profile))
    }

    @Test fun preciseCatchAllSelectionAndExternalReplyTo() {
        val received = letter.copy(to = "invoice@mail.example.invalid", cc = "external@another.invalid",
            replyTo = "help@another.invalid")
        assertEquals("invoice@mail.example.invalid", profile.forReply(received.to, received.cc))
        assertEquals("help@another.invalid" to "external@another.invalid", replyRecipients(received, email, true, profile))
    }

    @Test fun sentCatchAllReplyExcludesOwnedAddressesAndKeepsOriginalCustomers() {
        val sent = letter.copy(from = "Shop <Invoice@mail.example.invalid>", replyTo = "invoice@mail.example.invalid",
            to = "customer@another.invalid", cc = "another@mail.example.invalid, staff@another.invalid")
        assertEquals("customer@another.invalid" to "", replyRecipients(sent, email, false, profile))
        assertEquals("customer@another.invalid" to "staff@another.invalid", replyRecipients(sent, email, true, profile))
    }
}
