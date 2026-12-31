package org.schwier.leoposta

import java.io.IOException
import java.util.concurrent.CancellationException
import org.junit.Assert.*
import org.junit.Test

class AccountImportStateTest {
    private val account = Account("one@example.test", "fictional", "imap.example.test", "smtp.example.test")
    private val imported = AccountAddition(account, AccountColor.Orange)

    @Test fun failedColorWriteWaitsForAcknowledgement() {
        val state = AccountImportState()
        state.saveColor(imported) { a, color ->
            assertEquals(account, a)
            assertEquals(AccountColor.Orange, color)
            throw IOException("Fixture unavailable")
        }
        assertTrue(state.warning.value)
        state.saveColor(null) { _, _ -> fail("No write on removal") }
        state.saveColor(AccountAddition(account)) { _, _ -> fail("Automatic requires no write") }
        assertTrue(state.warning.value)
        state.dismiss()
        assertFalse(state.warning.value)
    }

    @Test fun successfulWritesAndCancellationLeaveNoWarning() {
        val state = AccountImportState()
        var saved: AccountColor? = null
        state.saveColor(imported) { _, color -> saved = color }
        assertEquals(AccountColor.Orange, saved)
        assertFalse(state.warning.value)
        assertThrows(CancellationException::class.java) {
            state.saveColor(imported) { _, _ -> throw CancellationException() }
        }
        assertFalse(state.warning.value)
    }
}
