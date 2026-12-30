package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class SenderTest {
    @Test fun resolveOnlyExplicitAddressesAndExactDomains() {
        val senders = Senders("a@example.test", "Erika", "Shop <shop@example.test>", "@first.test\nsecond.test")
        assertEquals("Shop", senders.resolve("SHOP@example.test").personal)
        assertEquals("one@second.test", senders.forReply("one@second.test", ""))
        assertEquals("shop@example.test", senders.forReply("other@example.test", "shop@example.test"))
        assertEquals("a@example.test", senders.forReply("a@sub.first.test", ""))
        for (invalid in listOf("x@sub.second.test", "x@evilfirst.test", "a@b@second.test", "a\nCc: b@first.test")) {
            assertThrows(IllegalArgumentException::class.java) { senders.resolve(invalid) }
        }
        assertThrows(IllegalArgumentException::class.java) { Senders("a@example.test", "", "", "*.example.test") }
    }
}
