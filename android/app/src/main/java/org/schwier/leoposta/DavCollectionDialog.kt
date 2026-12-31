package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Composable
internal fun DavCollectionDialog(
    account: Account, options: DavChoices, session: DavSelectionSession, busy: Boolean,
    close: () -> Unit, select: (DavAction) -> Unit
) {
    val directory = options.directory
    var creating by remember(options) { mutableStateOf(false) }
    var selected by remember(options) { mutableStateOf<DavAction?>(null) }
    var home by remember(options) { mutableStateOf(directory.homes.singleOrNull()) }
    var name by remember(options) { mutableStateOf("") }
    val action = selected
    val target = home
    val review = target?.let { session.pending(account, options.login, it) }
    val valid = target != null && validTaskName(directory, target, name)
    val canAdd = options.kind == DavKind.Task && directory.homes.isNotEmpty()
    val explanation = when (action) {
        is DavAction.Open -> "Neue Einträge und Änderungen für ${options.kind.label} werden in dieser Sammlung gespeichert."
        is DavAction.Create -> "Die neue Liste wird auf diesem Server erstellt und als Standard für Aufgaben festgelegt."
        null -> ""
    }
    AlertDialog(
        onDismissRequest = { if (!busy) close() },
        title = {
            Text(when {
                action is DavAction.Open -> "Als Standard verwenden?"
                action is DavAction.Create -> "Aufgabenliste anlegen?"
                creating -> "Neue Aufgabenliste"
                else -> "Sammlung auswählen"
            })
        },
        text = {
            when {
                action != null -> Column(Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(account.email)
                    Text(explanation)
                    when (action) {
                        is DavAction.Open -> {
                            Text(action.collection.title, style = MaterialTheme.typography.titleMedium)
                            Text(action.collection.url)
                        }
                        is DavAction.Create -> {
                            Text(action.name, style = MaterialTheme.typography.titleMedium)
                            Text(action.home)
                        }
                    }
                    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                }
                creating -> Column(Modifier.verticalScroll(rememberScrollState()),
                    verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(account.email)
                    if (directory.homes.size > 1) Text("Speicherort auswählen")
                    for (url in directory.homes) {
                        if (target == url) Text(url)
                        else OutlinedButton(onClick = { home = url }) { Text(url) }
                    }
                    if (review != null) {
                        Text("Die letzte Erstellung wurde nicht bestätigt. Bitte erst die vorhandenen Listen prüfen.")
                        OutlinedButton(onClick = { session.confirm(review) }) { Text("Ergebnis geprüft") }
                    }
                    OutlinedTextField(name, { name = it }, Modifier.fillMaxWidth(), singleLine = true,
                        label = { Text("Listenname") }, isError = target != null && name.isNotEmpty() && !valid)
                    if (target != null && name.isNotEmpty() && !valid) {
                        Text("Einen freien Namen mit höchstens 200 Zeichen ohne Steuerzeichen wählen.")
                    }
                }
                else -> LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    item {
                        Text(options.kind.label)
                        Text(account.email)
                        if (directory.incomplete) Text("Einige Speicherorte sind nicht zugänglich.")
                        if (directory.collections.isEmpty()) Text("Keine passende Sammlung gefunden.")
                        if (options.kind == DavKind.Task) {
                            for (address in directory.homes) {
                                val pending = session.pending(account, options.login, address) ?: continue
                                Text("Die letzte Erstellung wurde nicht bestätigt. Bitte die vorhandenen Listen prüfen.")
                                Text(address, style = MaterialTheme.typography.bodySmall)
                                OutlinedButton(onClick = { session.confirm(pending) }) { Text("Ergebnis geprüft") }
                            }
                        }
                    }
                    items(directory.collections, key = { it.url }) { item ->
                        val current = options.previous?.url == item.url
                        OutlinedButton(onClick = { selected = DavAction.Open(item) }, enabled = !current,
                            modifier = Modifier.fillMaxWidth()) {
                            Column(Modifier.fillMaxWidth()) {
                                Text(item.title)
                                Text(item.url, style = MaterialTheme.typography.bodySmall)
                                if (current) Text("Aktueller Standard")
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            when {
                action != null -> Button(enabled = !busy, onClick = { select(action) }) {
                    Text(if (action is DavAction.Open) "Übernehmen" else "Anlegen")
                }
                creating -> Button(enabled = valid && review == null, onClick = {
                    selected = DavAction.Create(requireNotNull(target), name.trim())
                }) { Text("Weiter") }
                canAdd -> OutlinedButton(onClick = { creating = true }) { Text("Neue Aufgabenliste") }
            }
        },
        dismissButton = { TextButton(enabled = !busy, onClick = close) { Text("Abbrechen") } }
    )
}
