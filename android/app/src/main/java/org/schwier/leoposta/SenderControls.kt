package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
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
    val client = viewModel<DavClient>()
    val session = viewModel<ContactEditSession>()
    val access = session.access
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    key(a, client, access) {
        var contacts by remember { mutableStateOf(emptyList<RecipientChoice>()) }
        val allowed = !s.sending && !s.uncertain && !s.armored && !s.restoring
        LaunchedEffect(lifecycle, allowed) {
            if (!allowed || access == null) return@LaunchedEffect
            lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                if (session.access !== access) return@repeatOnLifecycle
                try {
                    val login = withContext(Dispatchers.IO) { Dav.load(context, a, DavKind.Contact) }
                        ?: return@repeatOnLifecycle
                    val rows = client.contactChoices(login)
                    if (session.access !== access) return@repeatOnLifecycle
                    contacts = rows
                    awaitCancellation()
                } catch (e: CancellationException) { throw e }
                catch (_: Exception) { return@repeatOnLifecycle }
                finally { contacts = emptyList() }
            }
        }
        fun editable() = session.access === access && s.account == a && s.page == Page.Write &&
            !s.restoring && !s.sending && !s.busy && !s.uncertain && !s.armored
        RecipientField("An", { s.to }, ::editable, { contacts }, { listOf(s.cc, s.bcc) }) {
            s.to = it
            s.autosave()
        }
        RecipientField("Cc", { s.cc }, ::editable, { contacts }, { listOf(s.to, s.bcc) }) {
            s.cc = it
            s.autosave()
        }
        RecipientField("Bcc", { s.bcc }, ::editable, { contacts }, { listOf(s.to, s.cc) }) {
            s.bcc = it
            s.autosave()
        }
    }
}
