package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp

@Composable
internal fun AddCorrespondent(message: ParsedMail, enabled: Boolean, choose: (DavAddress) -> Unit) {
    val people = message.people
    if (people.isEmpty()) return
    var picking by remember(message) { mutableStateOf(false) }
    TextButton(onClick = { picking = true }, enabled = enabled) { Text("Zu Kontakten hinzufügen") }
    if (!picking) return
    AlertDialog(
        title = { Text("Person auswählen") },
        onDismissRequest = { picking = false },
        text = {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 420.dp)) {
                items(people, key = { it.email }) { person ->
                    TextButton(onClick = {
                        picking = false
                        choose(person)
                    }, enabled = enabled, modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth()) {
                            if (person.name != person.email) Text(person.name, style = MaterialTheme.typography.titleSmall)
                            Text(person.email)
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = { picking = false }) { Text("Abbrechen") } }
    )
}

@Composable
internal fun DuplicateAddress(person: DavAddress, login: DavLogin, cancel: () -> Unit, create: () -> Unit) {
    AlertDialog(
        title = { Text("Adresse bereits vorhanden") },
        onDismissRequest = cancel,
        text = {
            Column {
                Text(person.email)
                Text("Im gewählten Adressbuch gibt es bereits einen Kontakt mit dieser Adresse.")
                Text(login.url)
            }
        },
        confirmButton = { TextButton(onClick = create) { Text("Trotzdem hinzufügen") } },
        dismissButton = { TextButton(onClick = cancel) { Text("Abbrechen") } }
    )
}
