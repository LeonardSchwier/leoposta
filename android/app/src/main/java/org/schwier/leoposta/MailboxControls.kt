package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier

@Composable
internal fun FolderEditor(s: UiSession, folder: String? = null) {
    var menu by remember { mutableStateOf(false) }
    var operation by remember { mutableStateOf("") }
    var value by remember { mutableStateOf("") }
    if (folder == null) {
        TextButton({ operation = "Erstellen" }, enabled = !s.busy) { Text("Neuer Ordner") }
    } else if (!folder.equals("INBOX", true)) Box {
        IconButton({ menu = true }, enabled = !s.busy) { Icon(Icons.Default.MoreVert, "Ordner bearbeiten") }
        DropdownMenu(menu, { menu = false }) {
            for (choice in listOf("Umbenennen", "Leeren Ordner löschen")) {
                DropdownMenuItem({ Text(choice) }, { operation = choice; menu = false })
            }
        }
    }
    if (operation.isEmpty()) return
    val deleting = operation == "Leeren Ordner löschen"
    AlertDialog(
        onDismissRequest = { operation = "" },
        title = { Text(operation) },
        text = {
            if (deleting) Text("„$folder“ auf dem Server löschen? Nur leere eigene Ordner können entfernt werden.")
            else OutlinedTextField(value, { value = it }, singleLine = true, label = { Text("Ordnername") })
        },
        confirmButton = {
            TextButton({
                s.editFolder(folder, if (deleting) null else value.trim())
                value = ""
                operation = ""
            }, enabled = deleting || value.isNotBlank()) { Text(operation) }
        },
        dismissButton = { TextButton({ operation = "" }) { Text("Abbrechen") } }
    )
}

@Composable
internal fun ReaderTools(s: UiSession, letter: Letter, confirm: Boolean, confirmDelete: (Boolean) -> Unit) {
    var menu by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
        IconButton({ s.changeRead(letter) }, enabled = !s.busy) {
            Icon(Icons.Default.MarkEmailUnread, "Als ungelesen markieren")
        }
        IconButton({ s.fileSelected("Archive") }, enabled = !s.busy) {
            Icon(Icons.Default.Archive, "Archivieren")
        }
        IconButton({ confirmDelete(true) }, enabled = !s.busy) { Icon(Icons.Default.Delete, "Löschen") }
        IconButton({ s.headers(letter) }, enabled = !s.busy) { Icon(Icons.Default.Info, "Kopfzeilen anzeigen") }
        Box {
            IconButton({ menu = true }, enabled = !s.busy) { Icon(Icons.Default.Forum, "Unterhaltung") }
            DropdownMenu(menu, { menu = false }) {
                val related = s.letters.filter { sameThread(letter, it) }.sortedBy { it.date }
                if (related.isEmpty()) DropdownMenuItem({ Text("Keine weiteren geladenen Nachrichten") }, { menu = false })
                for (other in related.takeLast(30)) {
                    DropdownMenuItem({ Text(other.from + "\n" + other.subject, maxLines = 2) },
                        { menu = false; s.open(other) })
                }
            }
        }
    }
    if (confirm) AlertDialog(
        onDismissRequest = { confirmDelete(false) },
        title = { Text("Nachricht löschen?") },
        text = { Text("Im Papierkorb wird die Nachricht endgültig gelöscht. Sonst wird sie dorthin verschoben.") },
        confirmButton = { TextButton({ confirmDelete(false); s.fileSelected("Trash") }) { Text("Löschen") } },
        dismissButton = { TextButton({ confirmDelete(false) }) { Text("Abbrechen") } })
    s.headerText?.let { text ->
        AlertDialog(onDismissRequest = { s.headerText = null }, title = { Text("Kopfzeilen") },
            text = { SelectionContainer { Text(text, Modifier.verticalScroll(rememberScrollState())) } },
            confirmButton = { TextButton({ s.headerText = null }) { Text("Schließen") } })
    }
}

internal fun sameThread(first: Letter, second: Letter): Boolean {
    if (first.uid == second.uid) return false
    fun ids(m: Letter) = Regex("<[^<>\\s]+>").findAll(m.messageId + " " + m.references)
        .map { it.value }.toSet()
    return ids(first).intersect(ids(second)).isNotEmpty()
}
