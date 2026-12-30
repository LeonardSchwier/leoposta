package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.*

@Composable
internal fun SenderControls(s: UiSession, a: Account) {
    val profile = s.senders ?: Senders(a.email)
    val enabled = !s.sending && !s.busy && !s.uncertain && !s.armored
    var editing by remember { mutableStateOf(false) }
    TextButton({ editing = true }, enabled = enabled) { Text("Von · ${s.sender.ifEmpty { a.email }}") }
    if (!editing) return
    var name by remember { mutableStateOf(profile.name) }
    var aliases by remember { mutableStateOf(profile.aliases) }
    var domains by remember { mutableStateOf(profile.domains) }
    var chosen by remember { mutableStateOf(s.sender.ifBlank { a.email }) }
    var error by remember { mutableStateOf(false) }
    val entries = remember(name, aliases, domains) { runCatching { Senders(a.email, name, aliases, domains) }.getOrNull() }
    AlertDialog(onDismissRequest = { editing = false }, title = { Text("Absender auswählen") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                OutlinedTextField(name, { name = it }, singleLine = true, label = { Text("Anzeigename") })
                OutlinedTextField(aliases, { aliases = it }, label = { Text("Aliasse · eine Adresse je Zeile") })
                Text("Optional mit Name, z. B. Shop <shop@example.test>")
                OutlinedTextField(domains, { domains = it }, label = { Text("Catch-all-Domains · eine je Zeile") })
                entries?.addresses?.forEach { TextButton({ chosen = it }) { Text(it) } }
                OutlinedTextField(chosen, { chosen = it.trim() }, singleLine = true, label = { Text("Senden als") })
                if (error || entries == null) Text("Adressen, Namen und Domains prüfen.", color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = {
            TextButton({
                if (entries == null || chosen.isBlank() || runCatching { entries.resolve(chosen) }.isFailure) error = true
                else {
                    editing = false
                    s.saveSenders(entries, chosen)
                }
            }, enabled = enabled) { Text("Speichern") }
        },
        dismissButton = { TextButton({ editing = false }) { Text("Abbrechen") } })
}

@Composable
internal fun ContactSuggestions(a: Account, s: UiSession) {
    val context = LocalContext.current.applicationContext
    val contacts by produceState(emptyList<String>(), a) {
        try {
            value = withContext(Dispatchers.IO) {
                val login = Dav.load(context, a, DavKind.Contact) ?: return@withContext emptyList()
                Dav.fetch(login, DavKind.Contact).flatMap { it.document.values("EMAIL") }
                    .filter(::validRecipient).distinctBy(String::lowercase).sorted()
            }
        } catch (e: CancellationException) { throw e }
        catch (_: Exception) { value = emptyList() }
    }
    val enabled = !s.sending && !s.uncertain && !s.armored
    AddressField("An", s.to, enabled, contacts) { s.to = it; s.autosave() }
    AddressField("Cc", s.cc, enabled, contacts) { s.cc = it; s.autosave() }
    AddressField("Bcc", s.bcc, enabled, contacts) { s.bcc = it; s.autosave() }
}
