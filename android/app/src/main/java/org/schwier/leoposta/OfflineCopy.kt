package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.text.NumberFormat
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Date
import java.util.Locale

@Composable
internal fun OfflineCopy(a: Account, folders: List<String>, access: DavAccess, close: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    val state = remember(a, access) { MailCopyJobs(Offline(context), a, access, scope) }
    val leave = { state.close(); close() }
    BackHandler { leave() }
    LaunchedEffect(state) { state.reload(folders) }
    DisposableEffect(state) { onDispose { state.close() } }
    val choice = state.choice
    val saved = state.saved
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 16.dp)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            Text("Offline lesen", Modifier.weight(1f), style = MaterialTheme.typography.headlineSmall)
            TextButton(leave) { Text("Zurück") }
        }
        Text(a.email, style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary)
        Spacer(Modifier.height(8.dp))
        if (state.copying) {
            TransferProgress(state)
            return@Column
        }
        if (state.loading) {
            Text("Kopie wird geprüft …")
            return@Column
        }
        if (state.notice.isNotEmpty()) Text(state.notice)
        LazyColumn(Modifier.fillMaxWidth().weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp),
            contentPadding = PaddingValues(vertical = 12.dp)) {
            if (state.cleanupPending) item {
                Text("Alte Dateien konnten nicht vollständig entfernt werden.", color = MaterialTheme.colorScheme.error)
                TextButton({ state.reload(folders) }) { Text("Aufräumen wiederholen") }
            }
            if (choice == null) {
                item {
                    OutlinedButton({ state.reload(folders) }) { Text("Erneut versuchen") }
                    if (state.damage != null) {
                        TextButton({ state.prompt = CopyAction.ReviewDamage }) { Text("Beschädigte Kopie entfernen") }
                    }
                }
            } else {
                item {
                    Text("Zeitraum", style = MaterialTheme.typography.titleMedium)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        for (m in listOf(3, 12, 0)) FilterChip(
                            enabled = !state.waiting, selected = choice.selection.months == m, onClick = { state.choice = choice.months(m) },
                            label = { Text(if (m == 0) "Alle" else "$m Monate") }
                        )
                    }
                    Text(choice.summary(LocalDate.now(ZoneOffset.UTC)), style = MaterialTheme.typography.bodyMedium)
                    Button({ state.prompt = CopyAction.Download }, Modifier.fillMaxWidth().padding(top = 8.dp), enabled = !state.waiting) {
                        Text("Jetzt kopieren")
                    }
                    Text("Manueller Download mit Anhängen. Beim Verlassen stoppt die Übertragung.",
                        style = MaterialTheme.typography.bodySmall)
                }
                if (saved != null) item { SavedMail(saved, !state.waiting) { state.prompt = CopyAction.Remove } }
                item {
                    HorizontalDivider()
                    Text("Ordner auswählen", Modifier.padding(top = 12.dp), style = MaterialTheme.typography.titleMedium)
                    Text("Der Posteingang bleibt ausgewählt. Bis zu 100 Ordner und die letzten 5.000 Mails je Ordner. " +
                        "Bei mehr als 2 MiB wird nur der Listeneintrag gespeichert.",
                        style = MaterialTheme.typography.bodySmall)
                    if (choice.omitted) Text("Einige Ordnernamen können nicht gespeichert werden.",
                        color = MaterialTheme.colorScheme.error)
                }
                items(choice.names, key = { it }) { name ->
                    val checked = name in choice.selection.folders
                    val enabled = !state.waiting && choice.canToggle(name)
                    val previous = saved?.folders?.find { it.name == name }
                    ListItem(
                        headlineContent = { Text(if (name == "INBOX") "Posteingang" else name) },
                        leadingContent = { Checkbox(checked, onCheckedChange = null, enabled = enabled) },
                        supportingContent = previous?.let { row ->
                            @Composable {
                                val info = remember(row) { MailCopySummary(listOf(row)) }
                                Text("Gespeichert: ${row.available}/${row.listed} · ${info.storage}" +
                                    if (row.truncated) " · Ordner begrenzt" else "")
                            }
                        },
                        modifier = Modifier.toggleable(checked, enabled = enabled, role = Role.Checkbox) {
                            if (enabled) state.choice = choice.toggled(name)
                        }
                    )
                }
            }
        }
    }
    state.prompt?.let { action ->
        MailCopyDialog(a, state, action, confirm = { state.confirm(folders) })
    }
}

@Composable
private fun SavedMail(index: MailCopyIndex, enabled: Boolean, remove: () -> Unit) {
    val info = remember(index) { MailCopySummary(index.folders) }
    val date = remember(index) { DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.SHORT).format(Date(index.created)) }
    val period = if (index.months == 0) "Alle" else "${index.months} Monate"
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text("Auf diesem Gerät", style = MaterialTheme.typography.labelLarge)
            Text(info.counts, style = MaterialTheme.typography.titleMedium)
            Text("$date · $period · ${index.folders.size} Ordner")
            Text(info.storage, style = MaterialTheme.typography.bodyMedium)
            if (info.missing > 0) {
                val noun = if (info.missing == 1) "Nachricht" else "Nachrichten"
                Text("${info.missing} $noun nur als Listeneintrag")
            }
            if (info.truncated) Text("Mindestens ein Ordner war größer. Nur die neuesten 5.000 Mails je Ordner wurden geprüft.")
            TextButton(remove, enabled = enabled) { Text("Kopie entfernen") }
        }
    }
}

@Composable
private fun TransferProgress(state: MailCopyJobs) {
    val row = state.progress
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
        verticalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(when {
            state.stopping -> "Wird beendet …"
            state.paused -> "Pausiert"
            row == null -> "Verbindung wird aufgebaut …"
            else -> "Übertragung läuft"
        }, style = MaterialTheme.typography.titleMedium)
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Button(state::pause, enabled = !state.stopping) { Text(if (state.paused) "Fortsetzen" else "Pause") }
            OutlinedButton(state::stop, enabled = !state.stopping) { Text("Stoppen") }
        }
        if (row != null) {
            val part = if (row.total == 0) 1f else row.scanned.toFloat() / row.total
            LinearProgressIndicator(progress = { part }, modifier = Modifier.fillMaxWidth())
            Text(if (row.name == "INBOX") "Posteingang" else row.name)
            Text("${row.scanned} von ${row.total} geprüft · ${row.available} gespeichert")
            Text(NumberFormat.getIntegerInstance(Locale.GERMANY).format(row.bytes) + " Byte verschlüsselt")
        }
        Text("Laufende Anfragen können noch fertig werden. Die bisherige Kopie bleibt bis zum Abschluss verfügbar.")
    }
}

@Composable
private fun MailCopyDialog(account: Account, state: MailCopyJobs, action: CopyAction, confirm: () -> Unit) {
    val download = action == CopyAction.Download
    val replace = state.saved != null
    val title = when (action) {
        CopyAction.Download -> if (replace) "Offline-Kopie ersetzen?" else "Offline-Kopie anlegen?"
        CopyAction.ReviewDamage -> "Beschädigte Kopie entfernen?"
        CopyAction.Remove, CopyAction.Discard -> "Lokale Kopie löschen?"
    }
    val button = when (action) {
        CopyAction.Download -> if (replace) "Ersetzen" else "Anlegen"
        CopyAction.ReviewDamage -> "Weiter"
        CopyAction.Remove, CopyAction.Discard -> "Vom Gerät entfernen"
    }
    AlertDialog(
        onDismissRequest = { state.prompt = null },
        title = { Text(title) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Text(account.email)
                when {
                    download -> {
                        val choice = checkNotNull(state.choice)
                        Text(choice.summary(LocalDate.now(ZoneOffset.UTC)))
                        Text(choice.selection.folders.joinToString("\n") { if (it == "INBOX") "Posteingang" else it })
                        Text("Nach Abschluss ersetzt diese Auswahl alle bisherigen Offline-Mails und zwischengespeicherten Anhänge.")
                    }
                    action == CopyAction.ReviewDamage ->
                        Text("Die gespeicherten Ordner können nicht geprüft werden. Versuche es zuerst nach dem Entsperren erneut.")
                    else -> Text("Alle lokal kopierten Mails und Anhänge dieses Kontos werden gelöscht. Entwürfe und ausstehende Änderungen bleiben erhalten.")
                }
                Text("Auf dem Mailserver ändert sich nichts.")
            }
        },
        confirmButton = { TextButton(confirm) { Text(button) } },
        dismissButton = { TextButton({ state.prompt = null }) { Text("Abbrechen") } }
    )
}
