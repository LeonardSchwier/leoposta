package org.schwier.leoposta

import android.graphics.Bitmap
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.test.*
import androidx.test.core.app.ApplicationProvider
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class VisibleReaderTest {
    @get:Rule val compose = deviceComposeRule()

    private fun visible(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        val node = compose.onNode(matcher)
        compose.waitUntil(90_000) { node.isDisplayed() }
        return node.assertIsDisplayed()
    }

    @Test fun rendersPngAttachmentAndClosesItsPreview() {
        val bytes = ByteArrayOutputStream()
        val bitmap = Bitmap.createBitmap(32, 32, Bitmap.Config.ARGB_8888)
        try {
            bitmap.eraseColor(android.graphics.Color.RED)
            check(bitmap.compress(Bitmap.CompressFormat.PNG, 100, bytes))
        } finally {
            bitmap.recycle()
        }
        val file = Upload("tile.png", bytes.toByteArray())
        compose.setContent { ReaderAttachmentPreview(file) }
        val image = hasContentDescription("tile.png · Seite 1 von 1")
        val open = hasText("Bildvorschau · tile.png") and hasClickAction()
        compose.onNode(image).assertDoesNotExist()
        visible(open).performClick()
        visible(hasText("tile.png") and hasAnyAncestor(isDialog()))
        val pixels = visible(image).captureToImage().toPixelMap()
        val center = pixels[pixels.width / 2, pixels.height / 2]
        check(center.red > 0.9f && center.green < 0.1f && center.blue < 0.1f && center.alpha > 0.9f)
        visible(hasText("Schließen") and hasClickAction()).performClick()
        compose.waitUntil(90_000) { compose.onAllNodes(isDialog()).fetchSemanticsNodes().isEmpty() }
        compose.onNode(image).assertDoesNotExist()
        compose.onNode(open).assertIsDisplayed().assertIsEnabled()
    }

    @Test fun switchesToThePlainAlternativeAndBack() {
        val formatted = hasText("Garden heading", substring = true)
        val plain = hasText("Plain alternative")
        compose.setContent {
            RichReader("<strong>Garden heading</strong>", "Plain alternative", "")
        }
        visible(formatted)
        compose.onNode(plain).assertDoesNotExist()
        visible(hasText("Nur Text") and hasClickAction()).performClick()
        visible(plain)
        compose.onNode(formatted).assertDoesNotExist()
        visible(hasText("Formatiert anzeigen") and hasClickAction()).performClick()
        visible(formatted)
        compose.onNode(plain).assertDoesNotExist()
        compose.onNodeWithText("Nur Text").assertIsDisplayed()
    }

    @Test fun opensLocalConversationExplicitlyAndClosesIt() {
        withInterruptedImap { account, attempts ->
            val parent = Letter(1, "First", "Earlier note", 1, true, false, messageId = "<first@example.test>")
            val current = Letter(2, "Second", "Current note", 2, true, false,
                messageId = "<second@example.test>", references = parent.messageId)
            val unrelated = Letter(3, "Third", "Different note", 3, true, false, messageId = "<third@example.test>")
            val session = UiSession(ApplicationProvider.getApplicationContext()).apply {
                letters = listOf(current, unrelated, parent)
            }
            compose.setContent {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    ReaderNavigation(session, account, current, session.letters)
                }
            }
            val expand = hasText("Unterhaltung anzeigen") and hasClickAction()
            val summary = hasText("Unterhaltung · 2 von bis zu 30 Nachrichten")
            val earlier = hasText(parent.subject) and hasClickAction()
            compose.onNode(earlier).assertDoesNotExist()
            compose.onNode(summary).assertDoesNotExist()
            visible(expand).assertIsEnabled()
            assertEquals(0, attempts.get())
            compose.onNode(expand).performClick()
            visible(summary)
            assertEquals(1, attempts.get())
            visible(hasText("Teilansicht", substring = true))
            compose.onNode(earlier).performScrollTo().assertIsDisplayed().assertIsEnabled()
            compose.onNode(hasText(current.subject) and hasClickAction()).assertIsSelected().assertIsNotEnabled()
            compose.onNodeWithText(unrelated.subject).assertDoesNotExist()
            compose.onNodeWithText("Unterhaltung schließen").performScrollTo().performClick()
            visible(expand)
            compose.onNode(earlier).assertDoesNotExist()
            compose.onNode(summary).assertDoesNotExist()
            assertEquals(1, attempts.get())
            compose.runOnIdle { assertEquals(listOf(current, unrelated, parent), session.letters) }
        }
    }
}
