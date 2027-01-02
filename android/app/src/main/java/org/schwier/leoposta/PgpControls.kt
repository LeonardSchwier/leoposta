package org.schwier.leoposta

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.launch
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class PgpSelection : ViewModel() {
    var launch by mutableStateOf<(() -> Unit)?>(null)
    var owner by mutableStateOf<Account?>(null)
    var uri by mutableStateOf<Uri?>(null)
    var secret by mutableStateOf(false)
    var revision by mutableIntStateOf(0)
    var notice by mutableStateOf("")

    fun select(a: Account, privateKey: Boolean) {
        owner = a
        secret = privateKey
        notice = ""
        try {
            launch?.invoke()
        } catch (_: Exception) {
            notice = "Dateiauswahl nicht verfügbar."
        }
    }
}

@Composable
internal fun PgpImports(session: UiSession, unlocked: Boolean) {
    val state = viewModel<PgpSelection>()
    val context = LocalContext.current.applicationContext
    val chooser = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { selected ->
        state.uri = selected
    }
    DisposableEffect(state) {
        state.launch = { chooser.launch(arrayOf("*/*")) }
        onDispose { state.launch = null }
    }
    LaunchedEffect(unlocked, state.uri, session.account) {
        val uri = state.uri ?: return@LaunchedEffect
        if (!unlocked) return@LaunchedEffect
        val owner = state.owner
        val secret = state.secret
        if (owner == null || session.account != owner) {
            state.uri = null
            return@LaunchedEffect
        }
        try {
            val fingerprint = withContext(Dispatchers.IO) { PgpKeys(context).importFile(owner, uri, secret) }
            state.revision++
            state.notice = "Importiert · $fingerprint"
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            state.notice = "Import fehlgeschlagen. Schlüsseltyp und Kontoadresse prüfen."
        }
        state.uri = null
    }
}

@Composable
private fun KeyControls(account: Account) {
    val state = viewModel<PgpSelection>()
    Text("Datei importieren · ersetzt den jeweiligen Schlüssel dieses Kontos.",
        style = MaterialTheme.typography.bodySmall)
    Row {
        TextButton({ state.select(account, true) }, enabled = state.launch != null && state.uri == null) {
            Text("Privat")
        }
        TextButton({ state.select(account, false) }, enabled = state.launch != null && state.uri == null) {
            Text("Öffentlich")
        }
    }
    if (state.owner == account && state.notice.isNotBlank()) Text(state.notice)
}

@Composable
private fun PassphraseField(password: String, edit: (String) -> Unit) {
    OutlinedTextField(password, edit, Modifier.fillMaxWidth().mailSecretField(), singleLine = true,
        label = { Text("Schlüsselpassphrase") }, visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
            keyboardType = androidx.compose.ui.text.input.KeyboardType.Password))
}

@Composable
internal fun PgpCompose(a: Account, body: String, enabled: Boolean, recipient: String, change: (String) -> Unit) {
    var expanded by remember(a) { mutableStateOf(false) }
    TextButton({ expanded = !expanded }, enabled = enabled) { Text("OpenPGP · Nachrichtentext") }
    if (!expanded || !enabled) return
    val state = viewModel<PgpSelection>()
    val keys = remember { PgpKeysHolder() }
    val context = LocalContext.current.applicationContext
    var encrypt by remember { mutableStateOf(true) }
    var sign by remember { mutableStateOf(false) }
    var password by remember { mutableStateOf("") }
    var checked by remember(recipient, state.revision) { mutableStateOf("") }
    var error by remember { mutableStateOf("") }
    var working by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val currentBody by rememberUpdatedState(body)
    val currentRecipient by rememberUpdatedState(recipient)
    LaunchedEffect(a, state.revision) {
        try {
            val pair = withContext(Dispatchers.IO) {
                val store = PgpKeys(context)
                store.certificate(a)?.let(PgpText::fingerprint) to store.secret(a)?.let(PgpText::fingerprint)
            }
            keys.publicId = pair.first
            keys.privateId = pair.second
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            error = "Schlüssel konnten nicht geladen werden."
        }
    }
    Text("Betreff und Adressen bleiben sichtbar. Nur der Nachrichtentext wird verarbeitet.")
    KeyControls(a)
    Row(verticalAlignment = Alignment.CenterVertically) {
        Checkbox(encrypt, { encrypt = it }, enabled = !working)
        Text("Verschlüsseln")
    }
    if (encrypt) {
        Text("Für $recipient · ${keys.publicId ?: "Öffentlicher Schlüssel fehlt"}")
        OutlinedTextField(checked, { checked = it }, Modifier.fillMaxWidth(), enabled = !working,
            label = { Text("Extern geprüfter Fingerabdruck") },
            supportingText = { Text("Den Fingerabdruck über einen zweiten Kanal bestätigen.") })
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Checkbox(sign, { sign = it }, enabled = !working)
        Text("Signieren")
    }
    if (sign) {
        Text(keys.privateId ?: "Privater Schlüssel fehlt")
        PassphraseField(password) { password = it }
    }
    if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
    if (working) {
        androidx.compose.ui.window.Dialog(onDismissRequest = {}) {
            Surface(shape = MaterialTheme.shapes.large) {
                Row(Modifier.padding(24.dp), verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator()
                    Text("OpenPGP wird angewendet …", Modifier.padding(start = 16.dp))
                }
            }
        }
    }
    val verified = !encrypt || keys.publicId?.equals(checked.trim().replace(" ", ""), true) == true
    Button({
        working = true
        error = ""
        val useSigning = sign
        val useEncryption = encrypt
        val fingerprint = checked
        val phrase = password
        password = ""
        scope.launch {
            try {
                val output = withContext(Dispatchers.IO) {
                    val store = PgpKeys(context)
                    val privateKey = if (useSigning) requireNotNull(store.secret(a)) else null
                    val cert = if (useEncryption) requireNotNull(store.certificate(a)) else null
                    PgpText.protect(body, privateKey, phrase, cert, recipient, fingerprint)
                }
                check(body == currentBody && recipient == currentRecipient)
                change(output)
                expanded = false
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                error = "Text unverändert. Schlüssel, Empfänger und Passphrase prüfen."
            } finally {
                working = false
            }
        }
    }, enabled = !working && verified && (!sign || keys.privateId != null) && (sign || encrypt) && body.isNotBlank()) {
        Text(if (working) "In Arbeit …" else "Text umwandeln")
    }
}

private class PgpKeysHolder {
    var publicId by mutableStateOf<String?>(null)
    var privateId by mutableStateOf<String?>(null)
}

@Composable
internal fun PgpReader(a: Account, body: String, from: String) {
    key(a, body, from) { ProtectedText(a, body, from) }
}

@Composable
private fun ProtectedText(a: Account, body: String, from: String) {
    val armor = body.trim()
    if (!armor.startsWith("-----BEGIN PGP MESSAGE-----")) return
    var open by remember(a, body) { mutableStateOf(false) }
    OutlinedButton({ open = true }) { Text("OpenPGP prüfen und öffnen") }
    if (!open) return
    val context = LocalContext.current.applicationContext
    val state = viewModel<PgpSelection>()
    var password by remember { mutableStateOf("") }
    var result by remember(a, body, state.revision) { mutableStateOf<PgpResult?>(null) }
    var error by remember { mutableStateOf("") }
    var working by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    AlertDialog(
        onDismissRequest = { open = false },
        title = { Text("OpenPGP") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                KeyControls(a)
                if (result == null) PassphraseField(password) { password = it }
                if (error.isNotBlank()) Text(error, color = MaterialTheme.colorScheme.error)
                result?.let { output ->
                    Text(if (output.encrypted) "Entschlüsselt" else "Signierter Klartext")
                    Text(output.signatureNotice(from), color = if (output.signer != null &&
                        output.addresses.none { it.equals(from, true) }) MaterialTheme.colorScheme.error
                        else LocalContentColor.current)
                    HorizontalDivider()
                    Text(output.text)
                }
            }
        },
        confirmButton = {
            if (result == null) Button({
                val revision = state.revision
                val phrase = password
                password = ""
                working = true
                error = ""
                scope.launch {
                    try {
                        val opened = withContext(Dispatchers.IO) {
                            val store = PgpKeys(context)
                            PgpText.open(armor, store.secret(a), phrase, store.certificate(a))
                        }
                        if (revision == state.revision) result = opened
                        else error = "Schlüssel geändert. Bitte erneut prüfen."
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        error = "Prüfung fehlgeschlagen. Signatur, Schlüssel, Passphrase oder Daten ungültig."
                    } finally {
                        working = false
                    }
                }
            }, enabled = !working) { Text("Prüfen") }
        },
        dismissButton = { TextButton({ open = false }) { Text("Schließen") } }
    )
}
