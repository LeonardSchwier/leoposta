package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

internal fun commandLetters(letters: List<Letter>, query: String) = letters.asSequence()
    .filter { matchesMail(it.from, it.subject, query) || it.to.contains(query, true) }
    .sortedByDescending { it.date }.take(40).toList()

@Composable
internal fun Commands(s: UiSession, close: () -> Unit) {
    var query by remember { mutableStateOf("") }
    val commands = mapOf<String, () -> Unit>(
        "Schreiben" to { s.write(null) }, "Aktualisieren" to { s.refresh() },
        "Konten und Ordner" to { s.showFolders() },
        "Datumsreihenfolge wechseln" to { s.oldest = !s.oldest })
    val letters = remember(query, s.letters) { commandLetters(s.letters, query.trim()) }
    AlertDialog(onDismissRequest = close, title = { Text("Schnellzugriff") },
        text = {
            Column {
                OutlinedTextField(query, { query = it }, singleLine = true, label = { Text("Befehle, Ordner, Nachrichten") })
                LazyColumn(Modifier.heightIn(max = 420.dp)) {
                    for ((name, run) in commands) if (name.contains(query.trim(), true)) item {
                        TextButton({ close(); run() }) { Text(name) }
                    }
                    items(s.folders.filter { it.contains(query.trim(), true) }) { name ->
                        TextButton({ close(); s.chooseFolder(name) }) { Text("Ordner · $name") }
                    }
                    items(letters) { entry ->
                        TextButton({ close(); s.open(entry) }) { Text("${entry.subject}\n${entry.from}", maxLines = 2) }
                    }
                }
            }
        },
        confirmButton = { TextButton(close) { Text("Schließen") } })
}
