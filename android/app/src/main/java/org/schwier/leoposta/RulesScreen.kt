package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun RulesScreen(a: Account, folders: List<String>, close: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    var state by remember(a) { mutableStateOf<RuleState?>(null) }
    var busy by remember(a) { mutableStateOf(true) }
    var feedback by remember(a) { mutableStateOf("") }
    var baseline by remember(a) { mutableStateOf(false) }
    var editing by remember(a) { mutableStateOf<Int?>(null) }

    fun load() {
        busy = true
        scope.launch {
            try {
                state = withContext(Dispatchers.IO) { MailRules.load(context, a) }
                feedback = ""
            } catch (_: Exception) {
                feedback = "Regeln konnten nicht geladen werden."
            } finally {
                busy = false
            }
        }
    }

    fun save(items: List<MailRule>, start: Boolean = false) {
        val old = state ?: return
        if (busy) return
        busy = true
        scope.launch {
            try {
                state = withContext(Dispatchers.IO) { MailRules.save(context, a, old, items, start) }
                feedback = if (start) "Ausgangspunkt gespeichert." else "Regeln gespeichert."
                editing = null
            } catch (_: Exception) {
                feedback = "Speichern fehlgeschlagen. Regeln erneut laden und Verbindung prüfen."
            } finally {
                busy = false
            }
        }
    }

    LaunchedEffect(a) { load() }
    BackHandler { if (!busy) close() }
    val current = state
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
        TextButton(onClick = close, enabled = !busy) { Text("Zurück") }
        Text("Posteingangsregeln", style = MaterialTheme.typography.headlineSmall)
        Text(a.email)
        Text("Beim Aktualisieren des Posteingangs gilt für jede neue Nachricht die erste aktive passende Regel. Groß- und Kleinschreibung spielen keine Rolle.")
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (feedback.isNotEmpty()) Text(feedback)
        TextButton(onClick = { load() }, enabled = !busy) { Text("Regeln neu laden") }
        if (current != null) {
            when {
                current.mailboxChanged -> Text("Der Posteingang wurde neu angelegt. Zum Fortsetzen Ausgangspunkt neu setzen.")
                current.pending != null -> Text("Eine Aktion blieb unbestätigt. Regeln pausieren. Bitte Postfach prüfen und den Ausgangspunkt neu setzen.")
                current.cursor == null -> Text("Regeln pausieren bis zum ersten Ausgangspunkt.")
                else -> Text("Ausgangspunkt für neue Nachrichten gesetzt.")
            }
            OutlinedButton(onClick = { baseline = true }, enabled = !busy) {
                Text(if (current.cursor == null) "Ab jetzt anwenden" else "Ausgangspunkt neu setzen")
            }
            current.rules.forEachIndexed { index, rule ->
                HorizontalDivider()
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Switch(rule.enabled, onCheckedChange = { enabled ->
                        save(current.rules.toMutableList().apply { set(index, rule.copy(enabled = enabled)) })
                    }, enabled = !busy)
                    Text("${rule.field.label} enthält „${rule.needle}“", Modifier.padding(start = 12.dp))
                }
                Text(listOf(rule.action.label, rule.value).filter { it.isNotEmpty() }.joinToString(" · "))
                Row {
                    TextButton(onClick = { editing = index }, enabled = !busy) { Text("Ändern") }
                    TextButton(onClick = {
                        save(current.rules.toMutableList().apply { add(index - 1, removeAt(index)) })
                    }, enabled = !busy && index > 0) { Text("Nach oben") }
                    TextButton(onClick = {
                        save(current.rules.toMutableList().apply { removeAt(index) })
                    }, enabled = !busy) { Text("Löschen") }
                }
            }
            Button(onClick = { editing = current.rules.size }, enabled = !busy && current.rules.size < 64) {
                Text("Regel hinzufügen")
            }
        }
    }
    if (baseline && current != null) {
        AlertDialog(onDismissRequest = { baseline = false },
            title = { Text("Ab jetzt anwenden?") },
            text = { Text("Alle bereits im Posteingang vorhandenen Nachrichten werden übersprungen. Eine unbestätigte Aktion wird damit abgeschlossen.") },
            dismissButton = { TextButton({ baseline = false }) { Text("Abbrechen") } },
            confirmButton = {
                TextButton({ baseline = false; save(current.rules, true) }) { Text("Bestätigen") }
            })
    }
    val index = editing
    if (index != null && current != null) {
        RuleEditor(current.rules.getOrNull(index), folders, busy, feedback, { editing = null }) { rule ->
            save(current.rules.toMutableList().apply {
                if (index == size) add(rule) else set(index, rule)
            })
        }
    }
}

@Composable
private fun RuleEditor(
    initial: MailRule?, folders: List<String>, busy: Boolean, feedback: String,
    dismiss: () -> Unit, save: (MailRule) -> Unit
) {
    var field by remember { mutableStateOf(initial?.field ?: RuleField.FROM) }
    var needle by remember { mutableStateOf(initial?.needle.orEmpty()) }
    var action by remember { mutableStateOf(initial?.action ?: RuleAction.STAR) }
    var value by remember { mutableStateOf(initial?.value.orEmpty()) }
    val rule = runCatching { MailRule(initial?.enabled ?: true, field, needle.trim(), action, value) }.getOrNull()
    AlertDialog(
        onDismissRequest = { if (!busy) dismiss() },
        title = { Text("Regel bearbeiten") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                for (item in RuleField.entries) {
                    TextButton({ field = item }, enabled = !busy) {
                        RadioButton(item == field, null)
                        Text(item.label)
                    }
                }
                OutlinedTextField(needle, { needle = it.take(256) }, enabled = !busy,
                    label = { Text("Enthält den Text") }, singleLine = true)
                for (item in RuleAction.entries) {
                    TextButton({ if (action != item) value = ""; action = item }, enabled = !busy) {
                        RadioButton(item == action, null)
                        Text(item.label)
                    }
                }
                when (action) {
                    RuleAction.KEYWORD -> OutlinedTextField(value, { value = it.take(64) },
                        enabled = !busy, singleLine = true, label = { Text("Schlagwort") },
                        supportingText = { Text("A–Z, a–z, Ziffern und - _ . $") })
                    RuleAction.MOVE -> {
                        Text("Zielordner")
                        for (name in folders.filterNot { it.equals("INBOX", true) }) {
                            TextButton({ value = name }, enabled = !busy) {
                                RadioButton(value == name, null)
                                Text(name)
                            }
                        }
                    }
                    RuleAction.STAR -> Unit
                }
                if (feedback.isNotEmpty()) Text(feedback)
            }
        },
        confirmButton = {
            TextButton({ rule?.let(save) }, enabled = !busy && rule != null &&
                (action != RuleAction.MOVE || value in folders)) { Text("Speichern") }
        },
        dismissButton = { TextButton(dismiss, enabled = !busy) { Text("Abbrechen") } }
    )
}
