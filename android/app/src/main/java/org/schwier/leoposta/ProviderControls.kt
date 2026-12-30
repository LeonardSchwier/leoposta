package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import kotlinx.coroutines.*

@Composable
internal fun ProviderControls(email: String, apply: (Account) -> Unit) {
    val scope = rememberCoroutineScope()
    var suggestion by remember { mutableStateOf<Account?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf(false) }
    val domain = runCatching { Provider.domain(email) }.getOrNull() ?: return
    TextButton({
        busy = true
        error = false
        scope.launch {
            try {
                suggestion = withContext(Dispatchers.IO) { Provider.lookup(email) }
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { error = true }
            finally { busy = false }
        }
    }, enabled = !busy) { Text("Server für $domain bei Thunderbird suchen") }
    if (busy) LinearProgressIndicator()
    if (error) Text("Keine passenden Einstellungen. Bitte manuell eintragen.")
    val found = suggestion ?: return
    AlertDialog(onDismissRequest = { suggestion = null }, title = { Text("Server übernehmen?") },
        text = {
            Column {
                Text("Nur die Domain wurde abgefragt. Bei der Anmeldung erhalten diese Server das Passwort.")
                Text("IMAP · ${found.imap}:${found.imapPort} · ${if (found.imapTls) "TLS" else "STARTTLS"}")
                Text("SMTP · ${found.smtp}:${found.smtpPort} · ${if (found.smtpTls) "TLS" else "STARTTLS"}")
                if (!sameMailDomain(email, found.imap) || !sameMailDomain(email, found.smtp))
                    Text("Server außerhalb der E-Mail-Domain. Bitte beim Anbieter prüfen.", color = MaterialTheme.colorScheme.error)
            }
        },
        confirmButton = { TextButton({ apply(found); suggestion = null }) { Text("Übernehmen") } },
        dismissButton = { TextButton({ suggestion = null }) { Text("Abbrechen") } })
}

@Composable
internal fun TransportChoice(protocol: String, implicit: Boolean, change: (Boolean) -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Checkbox(!implicit, { change(!it) })
        Text("$protocol · STARTTLS erzwingen statt direktem TLS")
    }
}
