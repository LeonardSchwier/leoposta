package org.schwier.leoposta

import android.content.ClipData
import android.content.ClipboardManager
import android.os.Build
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.test.core.app.ApplicationProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.UUID
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class VisibleMarkdownTest {
    @get:Rule val compose = deviceComposeRule()

    @OptIn(ExperimentalTestApi::class)
    @Test fun dismissesMarkdownThenReplacesOnlyTheSelectionWithFormattedSource() {
        val context = ApplicationProvider.getApplicationContext<android.content.Context>()
        check(InstrumentationRegistry.getArguments().getString("pasteFixture") == "empty-avd")
        check(Build.VERSION.SDK_INT == 29 && Build.HARDWARE in setOf("ranchu", "goldfish"))
        check(context.packageName == "org.schwier.leoposta" && Vault.accounts(context).isEmpty())
        val clipboard = checkNotNull(context.getSystemService(ClipboardManager::class.java))
        val label = "fixture-" + UUID.randomUUID()
        val original = "Start old end"
        val markdown = "**plan**"
        val session = UiSession(ApplicationProvider.getApplicationContext()).apply {
            richText = true
            body = original
        }
        lateinit var editorView: android.view.View
        compose.setContent {
            val view = LocalView.current
            SideEffect { editorView = view }
            Column(Modifier.verticalScroll(rememberScrollState())) {
                RichBody(session)
            }
        }
        val editor = compose.onNode(hasSetTextAction() and hasText("Nachricht"))
        fun source() = editor.fetchSemanticsNode().config[SemanticsProperties.EditableText].text
        fun offer() {
            editor.performScrollTo().performClick()
            editor.performTextInputSelection(TextRange(6, 9))
            compose.onNodeWithText("Mit Formatierung einfügen").performScrollTo().performClick()
            compose.onNodeWithText("Text einfügen").assertIsDisplayed()
            compose.onNodeWithText(markdown).assertIsDisplayed()
            compose.onNodeWithText("Als Text einfügen").assertIsEnabled()
            compose.onNodeWithText("Markdown formatieren").assertIsEnabled()
            compose.runOnIdle { assertEquals(original, session.body) }
        }
        editor.performScrollTo().assertIsDisplayed()
        compose.runOnIdle {
            check(editorView.hasWindowFocus() && !clipboard.hasPrimaryClip())
            clipboard.setPrimaryClip(ClipData.newPlainText(label, markdown))
        }
        try {
            offer()
            compose.onNodeWithText("Abbrechen").performClick()
            compose.onNodeWithText("Text einfügen").assertDoesNotExist()
            assertEquals(original, source())
            compose.runOnIdle { assertEquals(original, session.body) }
            offer()
            compose.onNodeWithText("Markdown formatieren").performClick()
            compose.onNodeWithText("Text einfügen").assertDoesNotExist()
            assertEquals("Start **plan** end", source())
            compose.runOnIdle { assertEquals("Start **plan** end", session.body) }
            compose.onNodeWithText("Vorschau").performScrollTo().performClick()
            val output = compose.onNodeWithText("Start plan end", substring = true).performScrollTo().assertIsDisplayed()
            val text = output.fetchSemanticsNode().config[SemanticsProperties.Text].single()
            check(text.spanStyles.any { it.start == 6 && it.end == 10 && it.item.fontWeight == FontWeight.Bold })
            compose.onNodeWithText("Bearbeiten").performScrollTo().performClick()
            assertEquals("Start **plan** end", source())
        } finally {
            compose.runOnIdle {
                if (clipboard.primaryClipDescription?.label?.toString() == label) clipboard.clearPrimaryClip()
            }
        }
        compose.runOnIdle { check(!clipboard.hasPrimaryClip()) }
    }
}
