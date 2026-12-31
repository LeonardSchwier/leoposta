package org.schwier.leoposta

import android.view.KeyEvent
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp

private fun atEnd(value: String) = TextFieldValue(value, TextRange(value.length))

@Composable
internal fun RecipientField(
    label: String, read: () -> String, editable: () -> Boolean,
    contacts: () -> List<RecipientChoice>, others: () -> List<String>, change: (String) -> Unit
) {
    val value = read()
    val enabled = editable()
    var input by remember { mutableStateOf(atEnd(value)) }
    val display = if (input.text == value) input else atEnd(value)
    if (input.text != value) SideEffect { if (read() == value) input = display }
    var focused by remember { mutableStateOf(false) }
    val active = enabled && focused && display.selection == TextRange(value.length)
    val book = contacts()
    var dismissed by remember(active, display, book) { mutableStateOf(false) }
    val peers = others()
    val choices = remember(active, dismissed, value, book, peers) {
        if (active && !dismissed) recipientSuggestions(value, book, peers) else emptyList()
    }
    var highlight by remember(display, choices) { mutableIntStateOf(-1) }
    fun choose(choice: RecipientChoice) {
        if (!editable() || !focused || dismissed || input != display || choice !in choices) return
        val updated = applyRecipientChoice(value, read(), choice, contacts(), others()) ?: return
        input = atEnd(updated)
        change(updated)
    }
    fun handleKey(event: KeyEvent): Boolean {
        if (choices.isEmpty() || event.action != KeyEvent.ACTION_DOWN || event.isCanceled ||
            !event.hasNoModifiers() || !editable() || !focused || input != display || dismissed) return false
        when (event.keyCode) {
            KeyEvent.KEYCODE_ESCAPE -> dismissed = true
            KeyEvent.KEYCODE_DPAD_DOWN -> highlight = (highlight + 1) % choices.size
            KeyEvent.KEYCODE_DPAD_UP -> highlight = if (highlight <= 0) choices.lastIndex else highlight - 1
            KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER -> {
                val choice = choices.getOrNull(highlight) ?: return false
                if (event.repeatCount == 0) choose(choice)
            }
            else -> return false
        }
        return true
    }
    OutlinedTextField(
        value = display,
        onValueChange = { next ->
            if (editable() && read() == input.text) {
                val changed = next.text != input.text
                input = next
                if (changed) change(next.text)
            }
        },
        modifier = Modifier.fillMaxWidth().onFocusChanged { focused = it.isFocused }
            .onPreviewKeyEvent { handleKey(it.nativeKeyEvent) },
        enabled = enabled, label = { Text(label) }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
        isError = value.isNotBlank() && recipients(value, "", "") == null
    )
    choices.forEachIndexed { index, choice ->
        key(choice) {
            val current = index == highlight
            val scroll = remember { BringIntoViewRequester() }
            LaunchedEffect(current) { if (current) scroll.bringIntoView() }
            TextButton(
                onClick = { choose(choice) },
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).bringIntoViewRequester(scroll)
                    .focusProperties { canFocus = false }.semantics { selected = current },
                colors = if (current) ButtonDefaults.filledTonalButtonColors() else ButtonDefaults.textButtonColors()
            ) {
                Column(Modifier.fillMaxWidth()) {
                    if (choice.name.isNotEmpty()) Text(choice.name, style = MaterialTheme.typography.labelMedium)
                    Text(choice.email, style = MaterialTheme.typography.bodyLarge)
                }
            }
        }
    }
}
