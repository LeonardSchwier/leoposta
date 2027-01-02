package org.schwier.leoposta

import java.util.Locale
import org.junit.Assert.*
import org.junit.Test

class AppLockTest {
    private var stored = false
    private val lock = AppLock({ stored }, { stored = it })

    @Test fun aDeviceWithALockAlwaysAsksForIt() {
        assertEquals(LockGate.Confirm, lock.gate(secure = true))
        assertFalse(lock.withoutLock)
    }

    @Test fun withoutALockTheAppWarnsUntilTheOwnerContinues() {
        assertEquals(LockGate.Warn, lock.gate(secure = false))
        assertEquals(LockGate.Warn, lock.gate(secure = false))
        assertEquals(LockGate.Open, lock.continueWithout(secure = false))
        assertEquals(LockGate.Open, AppLock({ stored }, { stored = it }).gate(secure = false))
    }

    @Test fun theChoiceEndsAsSoonAsAndroidHasALockAgain() {
        lock.continueWithout(secure = false)
        assertEquals(LockGate.Confirm, lock.gate(secure = true))
        assertFalse(stored)
        assertEquals(LockGate.Warn, lock.gate(secure = false))
    }

    @Test fun aLateContinueCannotSkipAnExistingLock() {
        assertEquals(LockGate.Confirm, lock.continueWithout(secure = true))
        assertFalse(stored)
    }

    @Test fun theOwnerCanTakeTheChoiceBack() {
        lock.continueWithout(secure = false)
        lock.requireAgain()
        assertEquals(LockGate.Warn, lock.gate(secure = false))
    }

    @Test fun germanDevicesReadGermanAndOthersEnglish() {
        assertEquals("Ohne App-Sperre fortfahren", appLockText(Locale.forLanguageTag("de-AT")).proceed)
        assertEquals("Continue without app lock", appLockText(Locale.FRANCE).proceed)
        assertTrue(appLockText(Locale.US).body.contains("read your mail"))
    }
}
