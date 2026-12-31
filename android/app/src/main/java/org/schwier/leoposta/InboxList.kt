package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import java.text.DateFormat
import java.util.Date

import kotlin.math.roundToInt
import kotlinx.coroutines.*

private class InboxUndo(val folder: String, val keys: List<Long>)

internal class InboxWork : ViewModel() {
    private var owner: Account? = null
    private var source = ""
    var working by mutableStateOf(false)
    var notice by mutableStateOf("")
    private var undo by mutableStateOf<InboxUndo?>(null)
    var destinations by mutableStateOf<List<String>?>(null)

    fun belongs(a: Account, folder: String) = a == owner && folder == source
    fun canUndo() = undo != null

    internal fun rememberMove(batch: InboxBatch) {
        val keys = batch.undoKeys()
        undo = batch.destination?.takeIf { keys.isNotEmpty() }?.let { InboxUndo(it, keys) }
    }

    fun dismiss() {
        notice = ""
        undo = null
    }

    internal fun bind(a: Account, folder: String) {
        if (!belongs(a, folder)) dismiss()
        owner = a
        source = folder
    }

    fun loadFolders(a: Account, folder: String) {
        if (working) return
        bind(a, folder)
        working = true
        destinations = null
        viewModelScope.launch {
            try {
                destinations = withContext(Dispatchers.IO) { Mail.folders(a).filterNot { it == folder }.distinct() }
                if (destinations.isNullOrEmpty()) notice = "Kein Zielordner verfügbar."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                notice = "Ordner konnten nicht geladen werden."
            } finally {
                working = false
            }
        }
    }

    fun apply(s: UiSession, a: Account, folder: String, ids: List<Long>, change: InboxChange,
              target: String? = null, reverse: Boolean = false) {
        if (working || s.busy || s.account != a || s.folder != folder || (!reverse && ids.isEmpty())) return
        if (reverse && !belongs(a, folder)) return
        val previous = if (reverse) undo ?: return else null
        val operationSource = previous?.folder ?: folder
        val keys = previous?.keys ?: ids
        bind(a, folder)
        working = true
        destinations = null
        dismiss()
        viewModelScope.launch {
            try {
                val batch = withContext(Dispatchers.IO) {
                    if (change == InboxChange.Move || change == InboxChange.Archive) {
                        InboxActions.run(a, operationSource, keys, change, target)
                    } else {
                        OfflineFlags(s.getApplication()).change(a, operationSource, keys, change)
                    }
                }
                if (reverse) {
                    if (s.account == a && s.folder == folder && s.page == Page.Inbox && !s.busy) s.refresh()
                } else {
                    if (s.account == a && s.folder == folder) {
                        s.letters = applyInboxChanges(s.letters, batch.applied, change)
                    }
                    rememberMove(batch)
                }
                val title = when {
                    reverse -> "Zurückverschoben"
                    change == InboxChange.Archive -> "Archiv"
                    change == InboxChange.Move -> "Verschoben"
                    else -> change.title
                }
                notice = "$title · ${batch.description()}"
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                notice = if (change == InboxChange.Archive || change == InboxChange.Move) {
                    "Verschieben fehlgeschlagen. Ziel, Verbindung und Serverunterstützung für MOVE und UIDPLUS prüfen."
                } else "Aktion fehlgeschlagen. Postfach aktualisieren."
            } finally {
                working = false
            }
        }
    }
}

@Composable
internal fun InboxList(s: UiSession, results: List<Letter>, listState: LazyListState, selection: InboxSelection) {
    val a = s.account ?: return
    val folder = s.folder
    val work = viewModel<InboxWork>()
    val selected = selection.ids
    val target = selection.target
    DisposableEffect(s, selection) {
        s.pendingSelection = { selection.ids.isNotEmpty() || selection.prompt != null }
        onDispose { s.pendingSelection = { false } }
    }
    val chosen = results.filter { it.uid in selected }
    LaunchedEffect(selection, selected, results) {
        if (selection.ids == selected && chosen.size != selected.size) selection.clear()
    }
    LaunchedEffect(selection, selection.cursor) {
        val cursor = selection.cursor ?: return@LaunchedEffect
        val index = results.indexOfFirst { it.uid == cursor }
        if (index >= 0 && listState.layoutInfo.visibleItemsInfo.none { it.index == index }) listState.scrollToItem(index)
    }
    val available = !work.working && !s.busy
    val active = work.belongs(a, folder)
    fun toggle(uid: Long) {
        val current = selection.ids
        selection.replace(if (uid in current) current - uid else current + uid)
    }
    fun ask(change: InboxChange) = selection.ask(change, work, a, folder)
    BackHandler(selected.isNotEmpty()) { if (!work.working) selection.clear() }
    if (work.working) {
        androidx.compose.ui.window.Dialog(onDismissRequest = {}) {
            Surface(shape = MaterialTheme.shapes.large) {
                Row(Modifier.padding(24.dp), verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator()
                    Text("Aktion läuft …", Modifier.padding(start = 16.dp))
                }
            }
        }
    }
    if (active && work.notice.isNotEmpty()) {
        Surface(color = MaterialTheme.colorScheme.secondaryContainer) {
            Row(Modifier.fillMaxWidth().padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(work.notice, Modifier.weight(1f))
                if (work.canUndo()) TextButton({
                    work.apply(s, a, folder, emptyList(), InboxChange.Move, folder, reverse = true)
                }, enabled = available) { Text("Rückgängig") }
                IconButton({ work.dismiss() }) { Icon(Icons.Default.Close, "Hinweis schließen") }
            }
        }
    }
    val action = selection.prompt
    if (action != null && !work.working) {
        AlertDialog(
            onDismissRequest = { selection.prompt = null },
            title = { Text(action.title) },
            text = {
                Column {
                    Text(if (chosen.size == 1) chosen.first().subject.ifBlank { "(Kein Betreff)" }
                        else "${chosen.size} Nachrichten ausgewählt")
                    if (action == InboxChange.Move) {
                        LazyColumn(Modifier.heightIn(max = 280.dp)) {
                            items(work.destinations.orEmpty()) { name ->
                                NavigationDrawerItem(label = { Text(name) }, selected = name == target,
                                    onClick = { selection.target = name })
                            }
                        }
                    }
                    if (action == InboxChange.Archive || action == InboxChange.Move) {
                        Text("Rückgängig ist nur mit bestätigter Zielkennung möglich.",
                            style = MaterialTheme.typography.bodySmall)
                    }
                }
            },
            confirmButton = {
                TextButton({
                    work.apply(s, a, folder, chosen.map { it.uid }, action, target)
                    selection.clear()
                }, enabled = available && chosen.isNotEmpty() && chosen.size == selected.size &&
                    (action != InboxChange.Move || target != null)) { Text(action.title) }
            },
            dismissButton = { TextButton({ selection.prompt = null }) { Text("Abbrechen") } }
        )
    }
    if (selected.isNotEmpty()) {
        Surface(color = MaterialTheme.colorScheme.primaryContainer) {
            Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically) {
                IconButton({ selection.clear() }) { Icon(Icons.Default.Close, "Auswahl aufheben") }
                Text("${chosen.size} ausgewählt", style = MaterialTheme.typography.labelLarge)
                val read = if (chosen.any { !it.read }) InboxChange.Read else InboxChange.Unread
                val star = if (chosen.any { !it.starred }) InboxChange.Star else InboxChange.Unstar
                IconButton({ ask(read) }, enabled = available) {
                    Icon(if (read == InboxChange.Read) Icons.Default.MarkEmailRead else Icons.Default.MarkEmailUnread, read.title)
                }
                IconButton({ ask(star) }, enabled = available) {
                    Icon(if (star == InboxChange.Star) Icons.Default.Star else Icons.Default.StarBorder, star.title)
                }
                IconButton({ ask(InboxChange.Archive) }, enabled = available) {
                    Icon(Icons.Default.Archive, "Archivieren")
                }
                IconButton({ ask(InboxChange.Move) }, enabled = available) {
                    Icon(Icons.Default.Folder, "Verschieben")
                }
                TextButton({ selection.replace(results.mapTo(mutableSetOf()) { it.uid }) }, enabled = available) {
                    Text("Alle Treffer auswählen")
                }
            }
        }
    }
    LazyColumn(state = listState, contentPadding = PaddingValues(bottom = 100.dp)) {
        if (!s.busy && results.isEmpty() && s.feedback.isEmpty()) item {
            Text(if (s.query.isBlank()) "Dieser Ordner ist leer." else "Keine Treffer.", Modifier.padding(24.dp))
        }
        items(results, key = { it.uid }) { mail ->
            InboxRow(mail, mail.uid in selected, available && selected.isEmpty(),
                open = { if (selected.isEmpty()) s.open(mail) else toggle(mail.uid) },
                select = { toggle(mail.uid) },
                star = { if (selected.isEmpty()) s.star(mail) else toggle(mail.uid) },
                swipe = { operation ->
                    selection.replace(setOf(mail.uid))
                    ask(operation)
                })
            HorizontalDivider(Modifier.padding(start = 72.dp))
        }
        if (s.serverQuery.isEmpty() && s.hasMore) item {
            TextButton({ s.loadMore() }, enabled = available) {
                Text(if (s.oldest) "Neuere Nachrichten laden" else "Ältere Nachrichten laden")
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun InboxRow(
    mail: Letter, selected: Boolean, swipeEnabled: Boolean,
    open: () -> Unit, select: () -> Unit, star: () -> Unit, swipe: (InboxChange) -> Unit
) {
    val isChosen = selected
    var offset by remember(mail.uid) { mutableFloatStateOf(0f) }
    val swipeAction = if (offset < 0f) InboxChange.Archive else if (mail.read) InboxChange.Unread else InboxChange.Read
    val latestSwipe by rememberUpdatedState(swipe)
    Box(Modifier.fillMaxWidth().pointerInput(mail.uid, swipeEnabled, mail.read) {
        if (!swipeEnabled) return@pointerInput
        try {
            detectHorizontalDragGestures(
                onDragStart = { offset = 0f },
                onDragCancel = { offset = 0f },
                onDragEnd = {
                    val distance = offset
                    offset = 0f
                    if (kotlin.math.abs(distance) >= maxOf(90.dp.toPx(), size.width * 0.30f)) {
                        latestSwipe(if (distance < 0) InboxChange.Archive else if (mail.read) InboxChange.Unread else InboxChange.Read)
                    }
                }
            ) { _, delta -> offset = (offset + delta).coerceIn(-size.width * 0.7f, size.width * 0.7f) }
        } finally {
            offset = 0f
        }
    }) {
        if (offset != 0f) Box(Modifier.matchParentSize().background(MaterialTheme.colorScheme.secondaryContainer).padding(16.dp),
            contentAlignment = if (offset < 0) Alignment.CenterEnd else Alignment.CenterStart) {
            Icon(if (offset < 0) Icons.Default.Archive else Icons.Default.Email, swipeAction.title)
        }
        ListItem(
            colors = ListItemDefaults.colors(containerColor = if (selected) MaterialTheme.colorScheme.secondaryContainer
                else MaterialTheme.colorScheme.surface),
            modifier = Modifier.offset { IntOffset(offset.roundToInt(), 0) }
                .semantics { this.selected = isChosen }
                .combinedClickable(onClick = open, onLongClick = select, onLongClickLabel = "Auswählen"),
            leadingContent = {
                Box(Modifier.size(42.dp).background(MaterialTheme.colorScheme.primaryContainer, CircleShape),
                    contentAlignment = Alignment.Center) {
                    if (selected) Icon(Icons.Default.Check, "Ausgewählt")
                    else Text(mail.from.take(1).uppercase(), color = MaterialTheme.colorScheme.onPrimaryContainer)
                }
            },
            headlineContent = {
                Text(mail.from, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    fontWeight = if (mail.read) FontWeight.Normal else FontWeight.Bold)
            },
            supportingContent = {
                Text(mail.subject.ifBlank { "(Kein Betreff)" }, maxLines = 2, overflow = TextOverflow.Ellipsis)
            },
            trailingContent = {
                Column(horizontalAlignment = Alignment.End) {
                    Text(DateFormat.getDateInstance(DateFormat.SHORT).format(Date(mail.date)))
                    IconButton(star) {
                        Icon(if (mail.starred) Icons.Default.Star else Icons.Default.StarBorder,
                            if (mail.starred) "Markierung entfernen" else "Markieren")
                    }
                }
            }
        )
    }
}
