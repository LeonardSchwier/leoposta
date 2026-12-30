package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class ScreensTest {
    @Test fun singleRecipientOnly() {
        assertTrue(validRecipient("mail@example.org"))
        assertFalse(validRecipient("mail@example.org\r\nBcc: other@example.org"))
        assertFalse(validRecipient("a@example.org,b@example.org"))
    }

    @Test fun replyExtractsAddress() {
        assertEquals("a@example.org", replyAddress("Name <a@example.org>"))
        assertEquals("", replyAddress("missing"))
    }

    @Test fun searchMatchesEitherField() {
        assertTrue(matchesMail("Name", "Heute", "HEU"))
        assertTrue(matchesMail("Name", "Heute", "nam"))
        assertFalse(matchesMail("Name", "Heute", "morgen"))
    }
    @Test fun attachmentLimitsApplyAcrossTheDraft() {
        assertTrue(uploadFits(7, 1_048_575, 1))
        assertFalse(uploadFits(8, 0, 1))
        assertFalse(uploadFits(1, 1_048_575, 2))
    }
}
