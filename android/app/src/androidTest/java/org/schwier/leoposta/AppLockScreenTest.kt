package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Locale
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class AppLockScreenTest {
    @get:Rule val compose = deviceComposeRule()

    @Test fun warningOffersSettingsRetryAndContinuing() {
        val text = appLockText(Locale.US)
        val clicks = mutableListOf<String>()
        compose.setContent {
            NoLockScreen(text, { clicks += "settings" }, { clicks += "retry" }, { clicks += "continue" })
        }
        compose.onNodeWithText(text.title).assertIsDisplayed()
        compose.onNodeWithText(text.body).assertIsDisplayed()
        for (label in listOf(text.settings, text.retry, text.proceed)) {
            compose.onNodeWithText(label).performScrollTo().performClick()
        }
        compose.runOnIdle { assertEquals(listOf("settings", "retry", "continue"), clicks) }
    }

    @Test fun choiceIsStoredAndCanBeTakenBackFromTheAccountSetup() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val lock = AppLock.of(context)
        try {
            lock.continueWithout(secure = false)
            assertEquals(LockGate.Open, AppLock.of(context).gate(secure = false))
            compose.setContent {
                Leoposta(emptyList(), { error("Unexpected save") }, {}, false, {}, lock::requireAgain)
            }
            compose.onNodeWithText(appLockText().requireAgain).performScrollTo().performClick()
            compose.runOnIdle { assertEquals(LockGate.Warn, AppLock.of(context).gate(secure = false)) }
        } finally {
            lock.requireAgain()
        }
    }
}
