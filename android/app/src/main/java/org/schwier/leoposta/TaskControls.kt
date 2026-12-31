package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp

internal fun taskDeletePrompt(count: Int): String = when (count) {
    0 -> "Aufgabe löschen?"
    1 -> "Aufgabe und 1 Schritt löschen?"
    else -> "Aufgabe und $count Schritte löschen?"
}

@Composable
internal fun TaskControls(
    steps: TaskSteps, row: DavResource, enabled: Boolean,
    status: (Map<String, String>) -> Unit, add: (String) -> Unit
) {
    val doc = row.document
    val summary = doc.field("SUMMARY")
    val finished = taskDone(doc)
    val root = steps.rootUid(row)
    val children = steps.children(row)
    val reminder = remember(doc) { taskReminder(doc) }
    if (children.isNotEmpty()) {
        val done = children.count { taskDone(it.document) }
        Text("$done von ${children.size} Schritten erledigt", style = MaterialTheme.typography.bodyMedium)
    }
    when (reminder) {
        null -> Text("Erinnerung wie auf dem Server")
        "" -> Unit
        "0" -> Text("Erinnerung bei Fälligkeit")
        else -> Text("Erinnerung $reminder Minuten vor Fälligkeit")
    }
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        OutlinedButton(onClick = {
            status(mapOf("STATUS" to if (finished) "NEEDS-ACTION" else "COMPLETED"))
        }, enabled = enabled, modifier = Modifier.semantics {
            contentDescription = summary + if (finished) " wieder öffnen" else " abhaken"
        }) { Text(if (finished) "Wieder öffnen" else "Abhaken") }
        if (root != null) TextButton(onClick = { add(root) }, enabled = enabled,
            modifier = Modifier.semantics { contentDescription = "Schritt zu $summary hinzufügen" }) {
            Text("Schritt hinzufügen")
        }
    }
}

@Composable
internal fun TaskReminderField(doc: DavDocument?, fields: MutableMap<String, String>, enabled: Boolean) {
    val initial = remember(doc) { taskReminder(doc) }
    if (initial == null) {
        Text("Die vorhandene Erinnerung bleibt unverändert.")
        return
    }
    OutlinedTextField(fields[taskReminderKey] ?: initial, { value ->
        if (value == initial) fields.remove(taskReminderKey) else fields[taskReminderKey] = value
    }, modifier = Modifier.fillMaxWidth(), enabled = enabled, singleLine = true,
        label = { Text("Erinnerung in Minuten vor Fälligkeit") },
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
    Text("Leer für keine Erinnerung. 0 bedeutet bei Fälligkeit. Die Erinnerung wird auf dem Server gespeichert. " +
        "Leoposta meldet Aufgaben auf diesem Gerät noch nicht.", style = MaterialTheme.typography.bodySmall)
}
