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
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

internal fun MailRule.canToggle(folders: List<String>) = enabled || action != RuleAction.MOVE || value in folders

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
            val occupied = current.rules.sumOf { it.conditions.size }
            current.rules.forEachIndexed { index, rule ->
                HorizontalDivider()
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Switch(rule.enabled, modifier = Modifier.semantics { contentDescription = "Regel ${index + 1} aktiv" },
                        onCheckedChange = { enabled ->
                            if (rule.canToggle(folders))
                                save(current.rules.toMutableList().apply { set(index, rule.copy(enabled = enabled)) })
                        }, enabled = !busy && rule.canToggle(folders))
                    Column(Modifier.padding(start = 12.dp)) {
                        Text("Regel ${index + 1}", style = MaterialTheme.typography.titleSmall)
                        for (part in rule.conditions) Text("${part.field.label} ${part.operator.label} „${part.needle}“")
                    }
                }
                Text(listOf(rule.action.label, rule.value).filter { it.isNotEmpty() }.joinToString(" · "))
                if (rule.action == RuleAction.MOVE && rule.value !in folders)
                    Text("Zielordner nicht verfügbar. Bitte die Regel ändern.")
                if (rule.conditions.any { it.legacyControl })
                    Text("Der frühere Vergleich enthält Steuerzeichen. Bitte beim Bearbeiten ersetzen.")
                Row {
                    TextButton(onClick = { editing = index }, enabled = !busy,
                        modifier = Modifier.semantics { contentDescription = "Regel ${index + 1} ändern" }) { Text("Ändern") }
                    TextButton(onClick = {
                        save(current.rules.toMutableList().apply { add(index - 1, removeAt(index)) })
                    }, enabled = !busy && index > 0) { Text("Nach oben") }
                    TextButton(onClick = {
                        save(current.rules.toMutableList().apply { removeAt(index) })
                    }, enabled = !busy) { Text("Löschen") }
                }
            }
            if (current.rules.size >= 64 || occupied >= 128)
                Text("Grenze erreicht. Maximal 64 Regeln und 128 Bedingungen pro Konto.")
            Button(onClick = { editing = current.rules.size }, enabled = !busy && current.rules.size < 64 && occupied < 128) {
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
        val occupied = current.rules.filterIndexed { i, _ -> i != index }.sumOf { it.conditions.size }
        RuleEditor(current.rules.getOrNull(index), folders, busy, feedback, occupied, { editing = null }) { rule ->
            save(current.rules.toMutableList().apply {
                if (index == size) add(rule) else set(index, rule)
            })
        }
    }
}

internal data class RulePart(
    val field: RuleField = RuleField.FROM,
    val operator: RuleOperator = RuleOperator.CONTAINS,
    val needle: String = ""
) {
    override fun toString() = "RulePart(redacted)"
}

internal fun buildRule(
    enabled: Boolean, parts: List<RulePart>, action: RuleAction, value: String, folders: List<String>, occupied: Int
): MailRule? {
    if (occupied !in 0..127 || parts.size !in 1..minOf(20, 128 - occupied)) return null
    if (action == RuleAction.MOVE && value !in folders) return null
    return try {
        MailRule(enabled, parts.map { RuleCondition(it.field, it.operator, it.needle) }, action, value)
    } catch (_: IllegalArgumentException) {
        null
    }
}

@Composable
private fun <T> RuleChoices(
    name: String, options: List<T>, selected: T, busy: Boolean, label: (T) -> String, choose: (T) -> Unit
) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        OutlinedButton({ expanded = true }, enabled = !busy, modifier = Modifier.fillMaxWidth().semantics {
            contentDescription = name
        }) { Text(label(selected)) }
        DropdownMenu(expanded && !busy, { expanded = false }) {
            for (option in options) DropdownMenuItem(text = { Text(label(option)) }, onClick = {
                expanded = false
                choose(option)
            })
        }
    }
}

private class RuleLine(initial: RulePart = RulePart()) {
    var part by mutableStateOf(initial)
}

@Composable
private fun RuleEditor(
    initial: MailRule?, folders: List<String>, busy: Boolean, feedback: String, occupied: Int,
    dismiss: () -> Unit, save: (MailRule) -> Unit
) {
    val parts = remember(initial) {
        mutableStateListOf<RuleLine>().apply {
            initial?.conditions?.forEach { add(RuleLine(RulePart(it.field, it.operator, it.needle))) }
            if (isEmpty()) add(RuleLine())
        }
    }
    var action by remember(initial) { mutableStateOf(initial?.action ?: RuleAction.STAR) }
    var value by remember(initial) { mutableStateOf(initial?.value.orEmpty()) }
    val rule = buildRule(initial?.enabled ?: true, parts.map { it.part }, action, value, folders, occupied)
    AlertDialog(
        onDismissRequest = { if (!busy) dismiss() },
        title = { Text("Regel bearbeiten") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                Text("Alle Bedingungen müssen zutreffen.")
                parts.forEachIndexed { i, line ->
                    key(line) {
                        val part = line.part
                        val number = i + 1
                        Text("Bedingung $number", style = MaterialTheme.typography.titleSmall)
                        RuleChoices("Feld $number", RuleField.entries, part.field, busy, { it.label }) {
                            line.part = line.part.copy(field = it)
                        }
                        RuleChoices("Vergleich $number", RuleOperator.entries, part.operator, busy, { it.label }) {
                            line.part = line.part.copy(operator = it)
                        }
                        OutlinedTextField(part.needle, { line.part = line.part.copy(needle = it) }, enabled = !busy,
                            label = { Text("Vergleichstext $number") }, singleLine = true,
                            isError = part.needle.length > 256,
                            supportingText = { Text("Höchstens 256 Zeichen. Leerzeichen zählen mit.") })
                        if (parts.size > 1) TextButton({ if (parts.size > 1) parts.remove(line) }, enabled = !busy) {
                            Text("Bedingung $number entfernen")
                        }
                        HorizontalDivider()
                    }
                }
                val limit = minOf(20, 128 - occupied)
                if (parts.size < limit) TextButton({ if (parts.size < limit) parts.add(RuleLine()) }, enabled = !busy) {
                    Text("Bedingung hinzufügen")
                } else Text("Grenze erreicht. Maximal 20 Bedingungen je Regel und 128 pro Konto.")
                Text("Aktion", style = MaterialTheme.typography.titleSmall)
                for (item in RuleAction.entries) {
                    TextButton({ if (action != item) value = ""; action = item }, enabled = !busy) {
                        RadioButton(item == action, null)
                        Text(item.label)
                    }
                }
                when (action) {
                    RuleAction.KEYWORD -> OutlinedTextField(value, { value = it },
                        enabled = !busy, singleLine = true, label = { Text("Schlagwort") },
                        isError = value.isNotEmpty() && !validRuleKeyword(value),
                        supportingText = { Text("1–64 Zeichen aus A–Z, a–z, Ziffern und - _ . $") })
                    RuleAction.MOVE -> {
                        Text("Zielordner")
                        if (folders.none { !it.equals("INBOX", true) })
                            Text("Kein Zielordner verfügbar. Bitte zuerst die Ordner laden.")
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
            TextButton({ rule?.let(save) }, enabled = !busy && rule != null) { Text("Speichern") }
        },
        dismissButton = { TextButton(dismiss, enabled = !busy) { Text("Abbrechen") } }
    )
}
