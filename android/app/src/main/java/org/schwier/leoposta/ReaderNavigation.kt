package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sun.mail.imap.IMAPFolder
import java.text.DateFormat
import java.util.Date
import javax.mail.Folder
import javax.mail.search.HeaderTerm
import javax.mail.search.OrTerm
import kotlinx.coroutines.*

private class ReaderMatches(val rows: List<ReaderItem>, val partial: Boolean)

private fun findConversation(a: Account, current: ReaderItem, local: List<ReaderItem>, job: Job): ReaderMatches {
    val letter = current.letter
    val history = readerIds(letter.references)
    val ids = (readerIds(letter.messageId) + listOfNotNull(history.firstOrNull(), history.lastOrNull())).distinct()
    if (ids.isEmpty()) return ReaderMatches(listOf(current), false)
    val terms = OrTerm(ids.flatMap { id ->
        listOf("Message-ID", "References", "In-Reply-To").map { HeaderTerm(it, id) }
    }.toTypedArray())
    val rows = local.toMutableList()
    var partial = false
    Mail.connect(a).use { store ->
        val boxes = store.defaultFolder.list("*").filterIsInstance<IMAPFolder>()
            .filter { it.type and Folder.HOLDS_MESSAGES != 0 }
        val paths = linkedSetOf(current.folder, "INBOX")
        for (box in boxes) {
            if (box.attributes.any { it.lowercase() in setOf("\\sent", "\\archive", "\\all") } ||
                box.name.lowercase() in setOf("sent", "gesendet", "archive", "archiv", "all mail")) {
                paths.add(box.fullName)
            }
        }
        for (folder in paths.take(6)) {
            job.ensureActive()
            val box = store.getFolder(folder) as IMAPFolder
            try {
                box.open(Folder.READ_ONLY)
                val count = box.messageCount
                if (count > 5000) partial = true
                if (count > 0) {
                    val matches = box.search(terms, box.getMessages(maxOf(1, count - 4999), count))
                    if (matches.size > 90) partial = true
                    val letters = Mail.summaries(box, matches.takeLast(90).toTypedArray())
                    rows.addAll(letters.map { ReaderItem(folder, it) })
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                partial = true
            } finally {
                if (box.isOpen) box.close(false)
            }
        }
        if (paths.size > 6) partial = true
    }
    return ReaderMatches(readerConversation(current, rows), partial)
}

@Composable
internal fun ReaderNavigation(s: UiSession, a: Account, letter: Letter, ordered: List<Letter>) {
    val source = s.folder
    val index = ordered.indexOfFirst { it.uid == letter.uid }
    val current = remember(a, source, letter.uid) { ReaderItem(source, letter) }
    var expanded by remember(current) { mutableStateOf(false) }
    val canSearch = readerIds(letter.messageId).isNotEmpty() || readerIds(letter.references).isNotEmpty()
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween) {
        TextButton({ ordered.getOrNull(index - 1)?.let(s::open) }, enabled = !s.busy && index > 0) {
            Text("Vorherige")
        }
        if (index >= 0) Text("${index + 1} von ${ordered.size}", style = MaterialTheme.typography.labelMedium)
        TextButton({ ordered.getOrNull(index + 1)?.let(s::open) },
            enabled = !s.busy && index >= 0 && index < ordered.lastIndex) { Text("Nächste") }
    }
    if (!canSearch) return
    OutlinedButton({ expanded = !expanded }, enabled = !s.busy,
        modifier = Modifier.semantics { stateDescription = if (expanded) "Geöffnet" else "Geschlossen" }) {
        Text(if (expanded) "Unterhaltung schließen" else "Unterhaltung anzeigen")
    }
    if (!expanded) return
    val matches by produceState<ReaderMatches?>(null, current) {
        val local = s.letters.map { ReaderItem(source, it) }
        val job = currentCoroutineContext().job
        value = withContext(Dispatchers.IO) {
            try {
                findConversation(a, current, local, job)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                ReaderMatches(readerConversation(current, local), true)
            }
        }
    }
    val result = matches
    if (result == null) {
        LinearProgressIndicator(Modifier.fillMaxWidth().semantics { contentDescription = "Unterhaltung wird geladen" })
        return
    }
    Text("Unterhaltung · ${result.rows.size} von bis zu 30 Nachrichten", Modifier.semantics { heading() },
        style = MaterialTheme.typography.titleMedium)
    if (result.partial) Text("Teilansicht · Einige Ordner oder ältere Nachrichten fehlen möglicherweise.")
    for (row in result.rows) {
        val selected = row == current
        OutlinedButton({ s.openRelated(row.folder, row.letter) }, enabled = !selected && !s.busy,
            modifier = Modifier.fillMaxWidth().semantics { this.selected = row == current }) {
            Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                Text(row.letter.from, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(row.letter.subject.ifBlank { "(Kein Betreff)" }, maxLines = 2, overflow = TextOverflow.Ellipsis)
                val date = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT).format(Date(row.letter.date))
                Text("${row.folder} · $date" + if (selected) " · Aktuell" else "",
                    style = MaterialTheme.typography.labelSmall)
            }
        }
    }
}
