package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private enum class CopySection { Overview, Detail, Edit, Password }

private enum class CopyPrompt(val command: OfflineCommand, val title: String, val body: String, val confirm: String) {
    Download(OfflineCommand.Download, "Offline-Kopie anlegen?",
        "Alle Einträge dieser Sammlung werden abgerufen und verschlüsselt auf diesem Gerät gespeichert.", "Herunterladen"),
    Send(OfflineCommand.Upload, "Änderung übertragen?",
        "Leoposta prüft die Serverversion und überträgt diese Änderung, wenn das Original noch übereinstimmt.", "Jetzt übertragen"),
    Discard(OfflineCommand.Discard, "Lokale Änderung verwerfen?",
        "Die vorgemerkte Änderung geht verloren. Bereits auf dem Server gespeicherte Daten bleiben erhalten.", "Änderung verwerfen"),
    Remove(OfflineCommand.Remove, "Offline-Kopie entfernen?",
        "Die lokale Kopie wird gelöscht. Alle Daten auf dem Server bleiben erhalten.", "Lokal entfernen"),
    Erase(OfflineCommand.Erase, "Beschädigte Kopie entfernen?",
        "Der Inhalt lässt sich nicht prüfen. Nicht übertragene Änderungen gehen endgültig verloren.", "Trotzdem entfernen")
}

@Composable
internal fun OfflineDavScreen(account: Account, kind: DavKind, login: DavLogin, leave: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val grant = viewModel<DavFileSession>().access ?: return
    val client = viewModel<DavClient>()
    val work = viewModel<OfflineDavWork>()
    val tasks = viewModel<TaskWriteSession>()
    val scope = rememberCoroutineScope()
    val page = remember(account, kind, login, grant) { OfflineDavPage(context, account, grant, client, login, kind) }
    val owner = remember(page) { work.Owner(account, kind, login) }
    val focus = LocalFocusManager.current
    var section by remember(page) { mutableStateOf(CopySection.Overview) }
    var prompt by remember(page) { mutableStateOf<CopyPrompt?>(null) }
    var path by remember(page) { mutableStateOf("") }
    var title by remember(page) { mutableStateOf("") }
    var notes by remember(page) { mutableStateOf("") }
    var password by remember(page) { mutableStateOf("") }
    var query by remember(page) { mutableStateOf("") }
    val snapshot = page.snapshot
    val entry = snapshot?.listing?.find(path)
    val busy = owner.running
    val changing = busy || owner.uploading
    val review = kind == DavKind.Task && tasks.pending(account, login) != null

    fun show(next: CopySection) {
        section = next
        password = ""
        if (next != CopySection.Edit) {
            title = ""
            notes = ""
        }
        if (next == CopySection.Overview) path = ""
    }

    fun back() {
        if (owner.running) return
        when (section) {
            CopySection.Overview -> leave()
            CopySection.Edit -> show(CopySection.Detail)
            else -> show(CopySection.Overview)
        }
    }

    fun run(command: OfflineCommand) {
        if (owner.running || page.snapshot !== snapshot) return
        if (command == OfflineCommand.Upload && (review || tasks.writing)) return
        prompt = null
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            owner.submit(command) {
                val ok = page.execute(command, path, title, notes, password)
                if (ok || snapshot?.copy?.revision != page.snapshot?.copy?.revision) {
                    query = ""
                    val detail = (command == OfflineCommand.Edit || command == OfflineCommand.Upload) &&
                        page.snapshot?.listing?.find(path) != null
                    show(if (detail) CopySection.Detail else CopySection.Overview)
                }
            }
        }
    }

    LaunchedEffect(page) { run(OfflineCommand.Open) }
    BackHandler { back() }
    key(section, snapshot?.copy?.revision) {
        val scroll = rememberScrollState()
        LaunchedEffect(busy, page.message) {
            if (!busy && page.message.isNotEmpty()) {
                focus.clearFocus()
                scroll.scrollTo(0)
            }
        }
        Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().verticalScroll(scroll).padding(16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            val label = when (section) {
                CopySection.Overview -> "Zurück"
                CopySection.Detail -> "Zur Übersicht"
                else -> "Abbrechen"
            }
            TextButton(onClick = ::back, enabled = !busy) { Text(label) }
            Text("Offline-Kopie · ${kind.label}", style = MaterialTheme.typography.titleLarge)
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (page.message.isNotEmpty()) Text(page.message)
            if (!busy && owner.uploading) Text("Die letzte Übertragung läuft noch. Lesen ist weiterhin möglich.")
            if (section == CopySection.Overview || section == CopySection.Password) {
                Text(account.email)
                Text(login.url)
                Text("DAV-Benutzername: ${login.user}")
            }
            when {
                snapshot == null -> if (!busy) OutlinedButton(onClick = { run(OfflineCommand.Open) }) {
                    Text("Kopie erneut öffnen")
                }
                snapshot.damage != null -> {
                    Text("Kopie nicht lesbar. Nicht übertragene Änderungen könnten enthalten sein.")
                    OutlinedButton(enabled = !busy, onClick = { run(OfflineCommand.Open) }) { Text("Erneut prüfen") }
                    TextButton(enabled = !changing, onClick = { prompt = CopyPrompt.Erase }) { Text("Beschädigte Kopie entfernen") }
                }
                snapshot.copy == null -> {
                    Text("Noch keine Kopie auf diesem Gerät. Sie wird nur auf Wunsch aktualisiert.")
                    Button(enabled = !changing, onClick = { prompt = CopyPrompt.Download }) { Text("Kopie anlegen") }
                }
                section == CopySection.Password -> {
                    Text("Das neue Passwort wird nur für die angezeigte Sammlung geprüft. Die lokale Kopie bleibt unverändert.")
                    OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(), enabled = !busy,
                        label = { Text("Neues DAV-Passwort") }, singleLine = true,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
                        visualTransformation = PasswordVisualTransformation())
                    Button(enabled = !changing && password.isNotEmpty() && password.length <= 4096 &&
                        password.none(Char::isISOControl), onClick = { run(OfflineCommand.Password) }) {
                        Text("Prüfen und speichern")
                    }
                }
                section == CopySection.Edit && entry != null -> {
                    if (snapshot.copy.byPath[entry.path]?.document?.eventSeries == true)
                        Text("Änderungen betreffen die ganze Serie.")
                    OutlinedTextField(title, { title = it }, Modifier.fillMaxWidth(), enabled = !busy, singleLine = true,
                        label = { Text(if (kind == DavKind.Contact) "Name" else "Titel") })
                    OutlinedTextField(notes, { notes = it }, Modifier.fillMaxWidth(), enabled = !busy, minLines = 4,
                        maxLines = 8, label = { Text("Notizen") })
                    val valid = title.isNotBlank() && title.length <= 256 && title.none(Char::isISOControl) &&
                        notes.length <= 8192 && notes.none { it.isISOControl() && it != '\n' }
                    if (!valid) Text("Name oder Titel mit 1–256 Zeichen und Notizen mit bis zu 8192 Zeichen eingeben.")
                    if (entry.change == null && snapshot.copy.changes.size >= 100) {
                        Text("Zuerst eine der 100 offenen Änderungen abschließen.")
                    } else {
                        Button(enabled = valid && !changing, onClick = { run(OfflineCommand.Edit) }) { Text("Auf Gerät speichern") }
                    }
                }
                section == CopySection.Detail && entry != null -> {
                    OfflineDetail(page.book, snapshot.copy, entry, changing, review, {
                        title = entry.title
                        notes = entry.notes
                        show(CopySection.Edit)
                    }) { prompt = it }
                }
                else -> {
                    OfflineOverview(snapshot, busy, changing, query, { query = it }, { path = it; show(CopySection.Detail) },
                        { run(OfflineCommand.Download) }, { show(CopySection.Password) }, { prompt = CopyPrompt.Remove })
                }
            }
        }
    }
    prompt?.let { question ->
        AlertDialog(onDismissRequest = { prompt = null }, title = { Text(question.title) },
            text = { Text(question.body + "\n\n" + account.email + "\n" + login.url) },
            confirmButton = {
                TextButton(enabled = !changing, onClick = { if (prompt == question) run(question.command) }) {
                    Text(question.confirm)
                }
            }, dismissButton = { TextButton(onClick = { prompt = null }) { Text("Abbrechen") } })
    }
}

private fun OfflineMark.label() = when (this) {
    OfflineMark.Ready -> "Änderung vorgemerkt"
    OfflineMark.Verify -> "Bestätigung ausstehend"
    OfflineMark.Conflict -> "Konflikt mit dem Server"
}

private const val PAGE_SIZE = 25

@Composable
private fun OfflineOverview(
    snapshot: OfflineSnapshot, busy: Boolean, changing: Boolean, query: String, onQuery: (String) -> Unit, open: (String) -> Unit,
    refresh: () -> Unit, password: () -> Unit, remove: () -> Unit
) {
    val copy = checkNotNull(snapshot.copy)
    val listing = checkNotNull(snapshot.listing)
    val total = copy.changes.size
    val date = remember(copy) { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(copy.refreshedAt)) }
    Text("Letzter Abruf: $date")
    Text("${copy.resources.size} ${if (copy.resources.size == 1) "Eintrag" else "Einträge"} · ${snapshot.bytes} Byte")
    Text(when (total) {
        0 -> "Keine offenen Änderungen"
        1 -> "1 offene Änderung"
        else -> "$total offene Änderungen"
    }, style = MaterialTheme.typography.titleMedium)
    if (total > 0) Text("Offene Einträge stehen oben. Nur „Übertragen“ sendet eine Änderung an den Server.")
    Button(onClick = refresh, enabled = !changing) { Text("Neu abrufen") }
    OutlinedTextField(query, { if (it.length <= 256) onQuery(it) }, Modifier.fillMaxWidth(), enabled = !busy,
        label = { Text("Offline durchsuchen") }, singleLine = true)
    var offset by remember(listing, query) { mutableIntStateOf(0) }
    val results by key(listing, query) {
        produceState<List<OfflineDavEntry>?>(null) {
            value = withContext(Dispatchers.Default) { listing.search(query) }
        }
    }
    val hits = results
    if (hits == null) {
        LinearProgressIndicator(Modifier.fillMaxWidth())
    } else if (hits.isEmpty()) {
        Text(if (query.isBlank()) "Keine Einträge" else "Keine Treffer")
    } else {
        val end = minOf(hits.size, offset + PAGE_SIZE)
        if (hits.size > PAGE_SIZE) Text("${offset + 1}–$end von ${hits.size}")
        if (offset > 0) TextButton(onClick = { offset -= PAGE_SIZE }, enabled = !busy) { Text("Vorherige Einträge") }
        for (row in hits.subList(offset, end)) {
            key(row.path) {
                HorizontalDivider()
                TextButton(enabled = !busy, onClick = { open(row.path) }, modifier = Modifier.fillMaxWidth()) {
                    Column(Modifier.fillMaxWidth()) {
                        Text(row.title.ifBlank { "(ohne Titel)" }, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        row.change?.let { Text(it.mark.label(), style = MaterialTheme.typography.labelMedium) }
                        row.details.firstOrNull()?.let { (_, value) ->
                            Text(value, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
        }
        if (end < hits.size) TextButton(onClick = { offset = end }, enabled = !busy) { Text("Weitere Einträge") }
    }
    HorizontalDivider()
    OutlinedButton(onClick = password, enabled = !changing) { Text("DAV-Passwort ändern") }
    TextButton(onClick = remove, enabled = !changing && total == 0) { Text("Kopie entfernen") }
    if (total > 0) Text("Vor dem Entfernen alle offenen Änderungen klären.")
}

@Composable
private fun OfflineFields(title: String, notes: String, details: List<Pair<String, String>>) {
    Text(title.ifBlank { "(ohne Titel)" }, style = MaterialTheme.typography.titleLarge)
    for ((name, value) in details.take(50)) {
        Text(name, style = MaterialTheme.typography.labelMedium)
        Text(value)
    }
    if (details.size > 50) Text("Die ersten 50 Felder werden angezeigt.")
    if (notes.isNotEmpty()) {
        Text("Notizen", style = MaterialTheme.typography.labelMedium)
        Text(notes)
    }
}

@Composable
private fun OfflineDetail(
    book: OfflineDavBook, copy: OfflineDavCopy, entry: OfflineDavEntry, busy: Boolean, review: Boolean,
    edit: () -> Unit, confirm: (CopyPrompt) -> Unit
) {
    val change = entry.change
    if (change != null) {
        Text(change.mark.label(), style = MaterialTheme.typography.titleMedium)
        Text("Auf diesem Gerät", style = MaterialTheme.typography.labelLarge)
    }
    if (copy.byPath[entry.path]?.document?.eventSeries == true) Text("Kalenderserie")
    OfflineFields(entry.title, entry.notes, entry.details)
    if (change?.mark == OfflineMark.Conflict) {
        HorizontalDivider()
        Text("Auf dem Server", style = MaterialTheme.typography.labelLarge)
        val server = entry.server
        when {
            server == null -> Text("Der ursprüngliche Eintrag wurde nicht mehr gefunden.")
            else -> {
                if (server.field("UID") != change.uid) Text("An dieser Adresse liegt jetzt ein anderer Eintrag.")
                OfflineFields(server.field(book.titleKey), server.field(book.notesKey), server.offlineDetails(book))
            }
        }
    }
    if (change?.mark == OfflineMark.Verify) {
        Text("Bitte in der Übersicht „Neu abrufen“ wählen. Es erfolgt kein automatischer zweiter Versuch.")
    }
    if (book.canEdit(copy, entry.path)) {
        OutlinedButton(onClick = edit, enabled = !busy) { Text("Offline bearbeiten") }
    } else if (change == null) Text("Dieser Eintrag ist offline schreibgeschützt.")
    if (change?.mark == OfflineMark.Ready) {
        if (review) Text("Vor dem Übertragen erst die letzte Aufgabenänderung in der verbundenen Liste prüfen.")
        Button(enabled = !busy && !review, onClick = { confirm(CopyPrompt.Send) }) { Text("Übertragen") }
    }
    if (change != null) {
        TextButton(enabled = !busy, onClick = { confirm(CopyPrompt.Discard) }) { Text("Verwerfen") }
    }
}
