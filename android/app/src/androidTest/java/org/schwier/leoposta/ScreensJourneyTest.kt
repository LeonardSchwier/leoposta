package org.schwier.leoposta

import android.content.res.Configuration
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.isSpecified
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class ScreensJourneyTest {
    @get:Rule val compose = deviceComposeRule()

    @Test fun waitsForDeferredRowsBelowTheViewport() {
        val ready = mutableStateOf(false)
        var clicks = 0
        compose.setContent {
            LazyColumn(Modifier.height(128.dp)) {
                item { Button(onClick = { error("Unexpected creation") }) { Text("Neu") } }
                if (ready.value) {
                    items(7) { index -> Text("Item $index", Modifier.height(48.dp)) }
                    item { Button(onClick = { clicks++ }) { Text("Bearbeiten") } }
                }
            }
        }
        compose.onNodeWithText("Neu").assertIsEnabled()
        compose.onNodeWithText("Bearbeiten").assertDoesNotExist()
        val delayed = object : ComposeTestRule by compose {
            override fun waitUntil(timeoutMillis: Long, condition: () -> Boolean) {
                compose.waitUntil(timeoutMillis) {
                    val found = condition()
                    if (!found && !ready.value) compose.runOnIdle { ready.value = true }
                    found
                }
            }
        }
        delayed.davRow(hasText("Bearbeiten") and hasClickAction() and isEnabled()).performClick()
        compose.runOnIdle { assertEquals(1, clicks) }
    }

    @Test fun waitsForFolderActionsBeforeCheckingStatus() {
        val account = Account("a@example.test", "fictional", "imap.example.test", "smtp.example.test")
        val session = UiSession(androidx.test.core.app.ApplicationProvider.getApplicationContext())
        session.account = account
        session.page = Page.Folders
        session.busy = true
        val files = DavFileSession().apply { unlocked() }
        var clicks = 0
        compose.setContent {
            LazyColumn {
                item {
                    Button(onClick = { clicks++ }, enabled = !session.busy && files.access != null) {
                        Text("Kontostatus")
                    }
                }
            }
        }
        compose.onNodeWithText("Kontostatus").assertIsNotEnabled()
        val delayed = object : ComposeTestRule by compose {
            override fun waitUntil(timeoutMillis: Long, condition: () -> Boolean) {
                compose.waitUntil(timeoutMillis) {
                    val ready = condition()
                    if (!ready) compose.runOnIdle {
                        if (session.busy) {
                            files.lock()
                            session.busy = false
                        } else files.unlocked()
                    }
                    ready
                }
            }
        }
        delayed.awaitAccountFolders(session, account, files)
        val link = hasText("Kontostatus") and hasClickAction() and isEnabled()
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(link)
        compose.onNode(link).assertIsDisplayed().performClick()
        compose.runOnIdle { assertEquals(1, clicks) }
    }

    @Test fun taskValidationTargetsTheActiveEditor() {
        val message = "Aufgabendaten prüfen. Die Erinnerung ist ungültig."
        compose.setContent {
            Text(message)
            androidx.compose.material3.AlertDialog(
                onDismissRequest = {},
                title = { Text("Aufgabe bearbeiten") },
                text = { Text(message) },
                confirmButton = {}
            )
        }
        compose.onAllNodesWithText(message).assertCountEquals(2)
        compose.onNode(taskValidationInEditor())
            .assertIsDisplayed().assert(hasAnyAncestor(isDialog()))
    }

    @Test fun setupTracksSystemLightAndDarkMode() {
        val mode = mutableStateOf(Configuration.UI_MODE_NIGHT_NO)
        compose.setContent {
            val configuration = Configuration(LocalConfiguration.current).apply {
                uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or mode.value
            }
            CompositionLocalProvider(LocalConfiguration provides configuration) {
                Leoposta(emptyList(), { error("Unexpected save") }, {}, false, {})
            }
        }
        fun titleLuminance(): Float {
            val layouts = mutableListOf<TextLayoutResult>()
            compose.onNodeWithText("Leoposta").assertIsDisplayed()
                .performSemanticsAction(SemanticsActions.GetTextLayoutResult) { check(it(layouts)) }
            val color = layouts.single().layoutInput.style.color
            check(color.isSpecified && color.alpha > 0.9f)
            return color.luminance()
        }
        val light = titleLuminance()
        check(light < 0.2f)
        compose.runOnIdle { mode.value = Configuration.UI_MODE_NIGHT_YES }
        check(titleLuminance() > 0.65f)
        compose.runOnIdle { mode.value = Configuration.UI_MODE_NIGHT_NO }
        assertEquals(light, titleLuminance(), 0.001f)
    }

    @Test fun failedSnoozeDoesNotLeaveAWaitingRecord() {
        withInterruptedImap { account, attempts ->
            val letter = Letter(Mail.identity(1, 2), "Sender", "Later", 1, true, false,
                messageId = "<later@example.test>")
            val context = ApplicationProvider.getApplicationContext<android.content.Context>()
            val book = SnoozeBook(context, account)
            check(book.read().isEmpty())
            var completed = false
            compose.setContent { SnoozeControls(account, "INBOX", letter, true) { completed = true } }
            val snooze = compose.onNodeWithText("Zurückstellen")
            snooze.assertIsDisplayed().assertIsEnabled().performClick()
            assertEquals(0, attempts.get())
            compose.onNodeWithText("In drei Stunden").performScrollTo().performClick()
            val failure = compose.onNodeWithText("Aktion nicht bestätigt.", substring = true)
            compose.waitUntil(90_000) { failure.isDisplayed() }
            failure.assertIsDisplayed()
            snooze.assertIsDisplayed().assertIsEnabled()
            compose.runOnIdle { check(!completed) }
            assertEquals(1, attempts.get())
            check(book.read().isEmpty())
            check(!book.file.baseFile.exists())
        }
    }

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
