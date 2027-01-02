package org.schwier.leoposta

import android.view.KeyEvent as KeyInput
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.*
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal fun commandLetters(letters: List<Letter>, query: String) = letters.asSequence()
    .filter { matchesMail(it.from, it.subject, query) || it.to.contains(query, true) }
    .sortedByDescending { it.date }.take(40).toList()

private class CommandFolders {
    var loading by mutableStateOf(true)
    var notice by mutableStateOf("")
    var attempt by mutableIntStateOf(0)
}

@Composable
private fun commandFolders(s: UiSession, a: Account): CommandFolders {
    val state = remember(s, a) { CommandFolders() }
    LaunchedEffect(s, a, state.attempt) {
        try {
            val result = withContext(Dispatchers.IO) { Offline(s.getApplication()).folders(a) }
            if (s.account == a) {
                s.folders = (listOf("INBOX") + result.value).distinct()
                if (result.cached) state.notice = "Offline · gespeicherte Ordner"
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            state.notice = "Ordner konnten nicht geladen werden."
        } finally {
            state.loading = false
        }
    }
    return state
}

@Composable
private fun FolderStatus(state: CommandFolders) {
    if (state.loading) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (state.notice.isNotEmpty()) {
        Text(state.notice)
        TextButton({
            if (!state.loading) {
                state.loading = true
                state.notice = ""
                state.attempt++
            }
        }) { Text("Erneut versuchen") }
    }
}

private fun Modifier.dismissByEscape(close: () -> Unit) = onPreviewKeyEvent {
    val event = it.nativeKeyEvent
    if (event.keyCode == KeyInput.KEYCODE_ESCAPE && event.hasNoModifiers()) {
        if (event.action == KeyInput.ACTION_DOWN && event.repeatCount == 0) close()
        true
    } else false
}

@Composable
internal fun MailOptions(
    panel: MailDialog, s: UiSession, a: Account, monitoring: Boolean, toggle: () -> Unit,
    change: (MailDialog?) -> Unit
) {
    val close = { change(null) }
    if (panel == MailDialog.Commands) {
        Commands(s, a, change)
        return
    }
    val help = panel == MailDialog.Help
    val closeButton = remember { FocusRequester() }
    AlertDialog(
        modifier = Modifier.dismissByEscape(close),
        onDismissRequest = close,
        title = { Text(if (help) "Tastenkürzel" else "Einstellungen") },
        text = {
            if (help) LazyColumn(Modifier.heightIn(max = 440.dp)) {
                items(mailShortcutHelp) { (name, keys) ->
                    Row(Modifier.fillMaxWidth().padding(vertical = 8.dp)) {
                        Text(name, Modifier.weight(1f))
                        Text(keys, color = MaterialTheme.colorScheme.primary, modifier = Modifier.weight(1f))
                    }
                }
            } else {
                val state = commandFolders(s, a)
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    FolderStatus(state)
                    MonitorSettings(a, s.folders, monitoring, toggle)
                    TextButton({
                        close()
                        if (s.account == a && !s.busy && !s.restoring) s.showFolders()
                    }) { Text("Konten und Ordner") }
                }
            }
        },
        confirmButton = {
            TextButton(close, Modifier.focusRequester(closeButton)) { Text("Schließen") }
            LaunchedEffect(closeButton) { closeButton.requestFocus() }
        }
    )
}

@Composable
private fun Commands(s: UiSession, a: Account, change: (MailDialog?) -> Unit) {
    var query by remember { mutableStateOf("") }
    val term = query
    val folders = commandFolders(s, a)
    val choices = remember(term, s.folders, s.letters) { mailCommands(term, s.folders, s.letters) }
    var manual by remember(term) { mutableStateOf<MailChoice?>(null) }
    val index = paletteIndex(choices, manual, folders.loading)
    val list = rememberLazyListState()
    val field = remember { FocusRequester() }
    val close = { change(null) }
    fun choose(item: MailChoice?) {
        if (item == null || query != term || s.account != a || s.busy || s.moving || s.sending || s.restoring) return
        if (s.page != Page.Reader && s.page != Page.Inbox) return
        when (item) {
            is MailChoice.Folder -> if (item.name in s.folders) {
                close()
                s.chooseFolder(item.name)
            }
            is MailChoice.Message -> if (item.letter in s.letters) {
                close()
                s.open(item.letter)
            }
            is MailChoice.Action -> when (item.option) {
                MailAction.Preferences -> change(MailDialog.Preferences)
                MailAction.Shortcuts -> change(MailDialog.Help)
                MailAction.Write -> { close(); s.write(null) }
                MailAction.Refresh -> { close(); s.navigate(Page.Inbox); s.refresh() }
                MailAction.Folders -> { close(); s.showFolders() }
                MailAction.Sort -> { close(); s.navigate(Page.Inbox); s.toggleOrder() }
            }
        }
    }
    fun enter() = choose(choices.getOrNull(paletteIndex(choices, manual, folders.loading)))
    AlertDialog(
        modifier = Modifier.dismissByEscape(close),
        onDismissRequest = close, title = { Text("Schnellzugriff") },
        text = {
            Column {
                OutlinedTextField(
                    query, { query = it }, singleLine = true,
                    label = { Text("Befehle, Ordner, Nachrichten") },
                    keyboardActions = KeyboardActions(onDone = { enter() }),
                    modifier = Modifier.fillMaxWidth().focusRequester(field).onPreviewKeyEvent {
                        val event = it.nativeKeyEvent
                        if (!event.hasNoModifiers()) false else when (event.keyCode) {
                            KeyInput.KEYCODE_ENTER, KeyInput.KEYCODE_NUMPAD_ENTER -> {
                                if (event.action == KeyInput.ACTION_DOWN && event.repeatCount == 0) enter()
                                true
                            }
                            KeyInput.KEYCODE_DPAD_DOWN, KeyInput.KEYCODE_DPAD_UP -> {
                                if (event.action == KeyInput.ACTION_DOWN && event.repeatCount == 0) {
                                    val delta = if (event.keyCode == KeyInput.KEYCODE_DPAD_DOWN) 1 else -1
                                    manual = paletteStep(choices, paletteIndex(choices, manual, folders.loading), delta)
                                }
                                true
                            }
                            else -> false
                        }
                    })
                LaunchedEffect(field) { field.requestFocus() }
                FolderStatus(folders)
                if (choices.isEmpty() && !folders.loading) Text("Keine Treffer.")
                LazyColumn(Modifier.heightIn(max = 420.dp), state = list) {
                    itemsIndexed(choices) { i, item ->
                        val active = i == index
                        val label = when (item) {
                            is MailChoice.Action -> item.option.title
                            is MailChoice.Folder -> "Ordner · ${item.name}"
                            is MailChoice.Message -> "${item.letter.subject}\n${item.letter.from}"
                        }
                        TextButton({ choose(item) }, Modifier.fillMaxWidth().semantics { selected = active },
                            colors = ButtonDefaults.textButtonColors(containerColor =
                                if (active) MaterialTheme.colorScheme.secondaryContainer else Color.Transparent)
                        ) { Text(label, maxLines = 2) }
                    }
                }
                LaunchedEffect(index, term) {
                    if (index >= 0 && list.layoutInfo.visibleItemsInfo.none { it.index == index }) list.scrollToItem(index)
                }
            }
        },
        confirmButton = { TextButton(close) { Text("Schließen") } }
    )
}
