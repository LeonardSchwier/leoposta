package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class DeliveryStateTest {
    @Test fun neverSendEarlyOrWhenAcknowledgementIsMissing() {
        assertFalse(canDispatch(30000, 29999, false))
        assertTrue(canDispatch(30000, 30000, false))
        assertFalse(canDispatch(30000, 30001, true))
        assertFalse(canDispatch(0, 30001, false))
    }
    @Test fun sharedThreadRequiresExactIdentifiers() {
        val first = Letter(1,"","",1,false,false,messageId="<abc@example.test>")
        assertTrue(sameThread(first, first.copy(uid=2, references="<abc@example.test>")))
        assertFalse(sameThread(first, first.copy(uid=2, messageId="<aabc@example.test>")))
    }
}
