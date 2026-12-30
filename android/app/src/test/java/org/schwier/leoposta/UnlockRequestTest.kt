package org.schwier.leoposta

import androidx.lifecycle.SavedStateHandle
import org.junit.Assert.*
import org.junit.Test

class UnlockRequestTest {
    private val state = SavedStateHandle()
    private val request = UnlockRequest(state)

    @Test fun systemActivityReturnsBeforeResume() {
        assertTrue(request.resume())
        val code = checkNotNull(request.begin())
        request.stop()
        assertTrue(request.finish(code, confirmed = true, secure = true))
        assertFalse(request.resume())
        assertFalse(request.resume())
        request.stop()
        assertTrue(request.resume())
    }

    @Test fun systemActivityReturnsAfterResume() {
        assertTrue(request.resume())
        val code = checkNotNull(request.begin())
        request.stop()
        assertFalse(request.resume())
        assertNull(request.begin())
        assertTrue(request.finish(code, confirmed = true, secure = true))
        assertFalse(request.resume())
        assertFalse(request.finish(code, confirmed = true, secure = true))
    }

    @Test fun cancellationLeavesManualRetryAvailable() {
        assertTrue(request.resume())
        val code = checkNotNull(request.begin())
        request.stop()
        assertFalse(request.finish(code, confirmed = false, secure = true))
        assertFalse(request.resume())
        val retry = checkNotNull(request.begin())
        assertNotEquals(code, retry)
        assertFalse(request.finish(code, confirmed = true, secure = true))
        assertTrue(request.finish(retry, confirmed = true, secure = true))
    }

    @Test fun removedDeviceLockAndUnsolicitedResultsStayLocked() {
        assertFalse(request.finish(1, confirmed = true, secure = true))
        assertTrue(request.resume())
        val code = checkNotNull(request.begin())
        request.stop()
        assertFalse(request.finish(code, confirmed = true, secure = false))
        assertFalse(request.finish(code, confirmed = true, secure = true))
        assertFalse(request.resume())
        assertNotNull(request.begin())
    }

    @Test fun recreationRemembersOnlyTheOutstandingRequestAndNeverACompletedUnlock() {
        assertTrue(request.resume())
        val code = checkNotNull(request.begin())
        request.stop()
        val restored = UnlockRequest(state)
        assertFalse(restored.resume())
        assertNull(restored.begin())
        assertTrue(restored.finish(code, confirmed = true, secure = true))
        assertFalse(restored.resume())
        val fresh = UnlockRequest(state)
        assertTrue(fresh.resume())
        assertFalse(fresh.finish(code, confirmed = true, secure = true))
        assertNotEquals(code, fresh.begin())
    }

    @Test fun anOrdinaryBackgroundVisitRequiresAnotherPrompt() {
        assertTrue(request.resume())
        assertFalse(request.resume())
        request.stop()
        assertTrue(request.resume())
        assertFalse(request.resume())
    }

    @Test fun platformRequestCodesStaySeparateFromRegistryResults() {
        state["last"] = 0xfffe
        val last = checkNotNull(request.begin())
        assertEquals(0xffff, last)
        assertFalse(request.finish(last, confirmed = false, secure = true))
        val next = checkNotNull(request.begin())
        assertEquals(1, next)
        assertFalse(request.finish(0x10000 + next, confirmed = true, secure = true))
        assertFalse(request.finish(last, confirmed = true, secure = true))
        assertTrue(request.finish(next, confirmed = true, secure = true))
        assertEquals(setOf("last"), state.keys())
    }
}
