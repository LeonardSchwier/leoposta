package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import org.junit.Rule
import org.junit.Test

class ScreensJourneyTest {
    @get:Rule val compose = createComposeRule()

    @Test fun launchChecksSetupBeforeSaving() {
        compose.setContent {
            Leoposta(emptyList(), { error("Unexpected save") }, {}, false, {})
        }
        compose.onNodeWithText("Leoposta").assertIsDisplayed()
        compose.onNodeWithText("Konto speichern").performScrollTo().performClick()
        compose.onNodeWithText("Adresse und Passwort prüfen.").performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("E-Mail-Adresse").performScrollTo().performTextInput("a@example.test")
        compose.onNodeWithText("Passwort").performScrollTo().performTextInput("fictional")
        compose.onNodeWithText("Konto speichern").performScrollTo().performClick()
        compose.onNodeWithText("Server und Ports prüfen.").performScrollTo().assertIsDisplayed()
    }

    @Test fun contactCannotChangeRecipientsOfAnExistingDraft() {
        val session = UiSession(androidx.test.core.app.ApplicationProvider.getApplicationContext())
        session.account = Account("a@example.test", "fictional", "imap.example.test", "smtp.example.test")
        session.write(null)
        session.bcc = "private@example.test"
        session.body = "Draft"
        session.autosave()
        session.navigate(Page.Inbox)
        session.write(null, contact = "contact@example.test")
        org.junit.Assert.assertEquals("", session.to)
        org.junit.Assert.assertEquals("private@example.test", session.bcc)
        org.junit.Assert.assertEquals("Draft", session.body)
    }

    @Test fun composeRemovesAttachmentBeforeDiscard() {
        val account = Account("a@example.test", "fictional", "imap.example.test", "smtp.example.test")
        val session = UiSession(androidx.test.core.app.ApplicationProvider.getApplicationContext())
        session.account = account
        session.write(null)
        session.addUpload(Upload("probe.txt", byteArrayOf(1)))
        compose.setContent { Mailbox(session, account, listOf(account), {}, false, {}) }
        compose.onNodeWithText("probe.txt").performScrollTo().assertIsDisplayed()
        compose.onNodeWithContentDescription("Anhang entfernen").performClick()
        compose.onNodeWithText("probe.txt").assertDoesNotExist()
        compose.onNodeWithContentDescription("Zurück").performClick()
        compose.onNodeWithText("Entwurf verwerfen?").assertIsDisplayed()
        compose.onNodeWithText("Verwerfen").assertIsDisplayed().performClick()
        compose.waitForIdle()
        compose.onNodeWithText("Entwurf verwerfen?").assertDoesNotExist()
        val write = compose.onNodeWithText("Schreiben")
        compose.waitUntil(5000) { session.page == Page.Inbox }
        compose.runOnIdle { org.junit.Assert.assertEquals(Page.Inbox, session.page) }
        compose.waitUntil(5000) { write.isDisplayed() }
        write.assertIsDisplayed().assertHasClickAction()
    }
}
