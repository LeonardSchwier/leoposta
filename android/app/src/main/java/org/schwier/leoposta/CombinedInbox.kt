package org.schwier.leoposta

import android.content.Context
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.*

private const val WINDOW = 100
private const val MAX_WINDOW = 5000

@OptIn(ExperimentalCoroutinesApi::class)
private val inboxIO = Dispatchers.IO.limitedParallelism(3)

private class InboxPage(
    val rows: List<InboxEntry>,
    val colors: AccountColors,
    val notices: List<String>,
    val more: Boolean
)

private suspend fun loadInboxes(context: Context, accounts: List<Account>, limit: Int): InboxPage = coroutineScope {
    val cache = Offline(context)
    val flags = OfflineFlags(context)
    val requests = accounts.map { account ->
        async(inboxIO) {
            try {
                val list = cache.list(account, "INBOX", limit + 1)
                flags.sync(account, "INBOX", list)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
        }
    }
    val colors = loadAccountColors(context, accounts)
    val sources = requests.awaitAll()
    val notices = buildList {
        sources.forEachIndexed { index, snapshot ->
            val owner = accounts[index].email
            if (snapshot == null) add("$owner · nicht erreichbar")
            else if (snapshot.cached) add("$owner · gespeicherte Ansicht")
        }
        if (colors.unavailable.isNotEmpty()) add("Einige Kontofarben sind nicht lesbar. Automatische Farben werden verwendet.")
    }
    val rows = withContext(Dispatchers.Default) { inboxRows(sources.map { it?.value.orEmpty().take(limit) }) }
    InboxPage(rows, colors, notices, sources.any { it != null && it.value.size > limit })
}

@Composable
internal fun CombinedInbox(accounts: List<Account>, close: () -> Unit, open: (Account, Letter, Int) -> Unit) {
    key(accounts) {
        AllMail(accounts, close, open)
    }
}

@Composable
private fun AllMail(accounts: List<Account>, close: () -> Unit, open: (Account, Letter, Int) -> Unit) {
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    var page by remember { mutableStateOf<InboxPage?>(null) }
    var selected by remember { mutableStateOf(emptySet<InboxId>()) }
    var limit by remember { mutableIntStateOf(WINDOW) }
    var revision by remember { mutableIntStateOf(0) }
    var loading by remember { mutableStateOf(true) }
    var writing by remember { mutableStateOf(false) }
    var feedback by remember { mutableStateOf("") }
    val current = page
    val rows = current?.rows.orEmpty()
    val busy = loading || writing

    fun refresh(nextLimit: Int) {
        if (loading || writing || selected.isNotEmpty()) return
        loading = true
        limit = nextLimit
        feedback = ""
        revision++
    }

    LaunchedEffect(revision) {
        try {
            page = loadInboxes(context, accounts, limit)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            feedback = "Posteingänge konnten nicht aktualisiert werden."
        } finally {
            loading = false
        }
    }

    fun toggle(id: InboxId) {
        if (!loading && !writing) selected = if (id in selected) selected - id else selected + id
    }

    fun apply(ids: Set<InboxId>, change: InboxChange) {
        if (loading || writing || ids.isEmpty() || current == null) return
        writing = true
        feedback = ""
        scope.launch {
            try {
                val report = withContext(Dispatchers.IO) {
                    val flags = OfflineFlags(context)
                    applyInboxFlags(ids, change) { owner, uids, action ->
                        ensureActive()
                        flags.change(accounts[owner], "INBOX", uids, action)
                    }
                }
                page = InboxPage(updateInboxRows(rows, report, change), current.colors, current.notices, current.more)
                feedback = report.description()
                selected = emptySet()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                feedback = "Änderungen nicht bestätigt. Bitte aktualisieren."
                selected = emptySet()
            } finally {
                writing = false
            }
        }
    }

    fun back() {
        if (writing) return
        if (selected.isNotEmpty()) selected = emptySet() else close()
    }

    BackHandler { back() }
    Column(Modifier.fillMaxSize().safeDrawingPadding()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(::back, enabled = !writing) {
                Icon(Icons.Default.Close, if (selected.isEmpty()) "Zurück" else "Auswahl aufheben")
            }
            if (selected.isEmpty()) {
                Text("Alle Posteingänge", Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                IconButton({ refresh(limit) }, enabled = !busy) {
                    Icon(Icons.Default.Refresh, "Aktualisieren")
                }
            } else {
                val chosen = rows.filter { it.id in selected }
                val read = if (chosen.any { !it.letter.read }) InboxChange.Read else InboxChange.Unread
                val star = if (chosen.any { !it.letter.starred }) InboxChange.Star else InboxChange.Unstar
                Text("${selected.size} ausgewählt", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                val ready = !busy && chosen.size == selected.size
                IconButton({ apply(selected, read) }, enabled = ready) {
                    Icon(if (read == InboxChange.Read) Icons.Default.MarkEmailRead else Icons.Default.MarkEmailUnread, read.title)
                }
                IconButton({ apply(selected, star) }, enabled = ready) {
                    Icon(if (star == InboxChange.Star) Icons.Default.Star else Icons.Default.StarBorder, star.title)
                }
            }
        }
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (feedback.isNotEmpty()) {
            Text(feedback, Modifier.padding(horizontal = 16.dp, vertical = 6.dp)
                .semantics { liveRegion = LiveRegionMode.Polite }, style = MaterialTheme.typography.bodyMedium)
        }
        if (current == null && loading) Text("Posteingänge werden geladen …", Modifier.padding(16.dp))
        if (current != null) {
            val date = remember { DateFormat.getDateInstance(DateFormat.SHORT) }
            LazyColumn(Modifier.fillMaxSize()) {
                item {
                    Text("${rows.size} Nachrichten · bis zu $limit pro Konto", Modifier.padding(16.dp),
                        style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                items(current.notices) { Text(it, Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) }
                items(rows, key = { "${it.id.owner}/${it.id.uid}" }) { entry ->
                    val id = entry.id
                    val account = accounts[id.owner]
                    val color = AccountColor.resolve(id.owner, current.colors.choices[account])
                    CombinedRow(account.email, color, entry.letter, date, !busy, id in selected, selected.isNotEmpty(),
                        open = {
                            if (selected.isNotEmpty()) toggle(id)
                            else if (!loading && !writing) open(account, entry.letter, limit)
                        },
                        select = { toggle(id) },
                        star = { apply(setOf(id), it) })
                    HorizontalDivider()
                }
                if (current.more) item {
                    if (limit < MAX_WINDOW) {
                        TextButton({ refresh(minOf(MAX_WINDOW, limit + WINDOW)) },
                            enabled = !busy && selected.isEmpty(), modifier = Modifier.fillMaxWidth()) {
                            Text("Ältere Nachrichten laden")
                        }
                    } else Text("Weitere Nachrichten findest du im jeweiligen Konto.", Modifier.padding(16.dp))
                }
            }
        }
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun CombinedRow(
    address: String, color: AccountColor, letter: Letter, date: DateFormat, enabled: Boolean,
    chosen: Boolean, selecting: Boolean, open: () -> Unit, select: () -> Unit, star: (InboxChange) -> Unit
) {
    ListItem(
        modifier = Modifier.fillMaxWidth().semantics {
            selected = chosen
            stateDescription = if (letter.read) "Gelesen" else "Ungelesen"
        }.combinedClickable(enabled = enabled, onClick = open, onLongClick = select, onLongClickLabel = "Auswählen"),
        colors = ListItemDefaults.colors(containerColor =
            if (chosen) MaterialTheme.colorScheme.secondaryContainer else MaterialTheme.colorScheme.surface),
        leadingContent = {
            Box(Modifier.size(5.dp, 56.dp).background(color.swatch, RoundedCornerShape(4.dp))
                .semantics { contentDescription = "Kontofarbe " + color.label })
        },
        overlineContent = {
            Text(address, maxLines = 1, overflow = TextOverflow.Ellipsis, color = MaterialTheme.colorScheme.primary)
        },
        headlineContent = {
            Text(letter.from, maxLines = 1, overflow = TextOverflow.Ellipsis,
                fontWeight = if (letter.read) FontWeight.Normal else FontWeight.Bold)
        },
        supportingContent = {
            Text(letter.subject.ifBlank { "(Kein Betreff)" }, maxLines = 2, overflow = TextOverflow.Ellipsis)
        },
        trailingContent = {
            Column(horizontalAlignment = Alignment.End) {
                Text(date.format(Date(letter.date)))
                if (selecting) {
                    Checkbox(checked = chosen, onCheckedChange = null, modifier = Modifier.size(48.dp))
                } else {
                    val action = if (letter.starred) InboxChange.Unstar else InboxChange.Star
                    IconButton({ star(action) }, enabled = enabled) {
                        Icon(if (letter.starred) Icons.Default.Star else Icons.Default.StarBorder, action.title)
                    }
                }
            }
        }
    )
}
