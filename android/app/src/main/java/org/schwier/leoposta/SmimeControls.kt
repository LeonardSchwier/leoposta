package org.schwier.leoposta

import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.*

internal class SmimeSelection : ViewModel() {
    var launch by mutableStateOf<(() -> Unit)?>(null)
    var owner by mutableStateOf<Account?>(null)
    var own by mutableStateOf(false)
    var selected by mutableStateOf<Uri?>(null)
    var address by mutableStateOf("")
    var notice by mutableStateOf("")

    fun select(a: Account, privateFile: Boolean, recipient: String) {
        owner = a
        own = privateFile
        address = recipient
        selected = null
        notice = ""
        try {
            checkNotNull(launch).invoke()
        } catch (_: Exception) {
            notice = "Dateiauswahl nicht verfügbar."
        }
    }
}

@Composable
internal fun SmimePickers(unlocked: Boolean) {
    val state = viewModel<SmimeSelection>()
    val chooser = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
        state.selected = it
    }
    DisposableEffect(state, unlocked) {
        state.launch = if (unlocked) ({ chooser.launch(arrayOf("*/*")) }) else null
        onDispose { state.launch = null }
    }
}

@Composable
private fun SmimePassword(value: String, update: (String) -> Unit) {
    OutlinedTextField(value, update, Modifier.mailSecretField(), label = { Text("PKCS#12-Passwort") },
        singleLine = true, visualTransformation = PasswordVisualTransformation(),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
}

@Composable
private fun SmimeActions(
    a: Account, recipient: String, enabled: Boolean, ownOnly: Boolean,
    action: @Composable (Boolean, (suspend (SmimeKeys, CharArray) -> String, (String) -> Unit) -> Unit) -> Unit
) {
    val state = viewModel<SmimeSelection>()
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    var password by remember(a) { mutableStateOf("") }
    var busy by remember(a) { mutableStateOf(false) }
    var notice by remember(a) { mutableStateOf("") }
    val uri = state.selected.takeIf { state.owner == a && (state.own || state.address == recipient) }
    fun perform(work: suspend (SmimeKeys, CharArray) -> String, done: (String) -> Unit) {
        if (busy) return
        val pass = password.toCharArray()
        password = ""
        busy = true
        notice = ""
        scope.launch {
            try {
                val result = withContext(Dispatchers.IO) { work(SmimeKeys(context), pass) }
                done(result)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                notice = "S/MIME fehlgeschlagen. Passwort, Adresse, Zertifikatskette und Nachrichtenformat prüfen."
            } finally {
                pass.fill('\u0000')
                busy = false
            }
        }
    }
    val usable = enabled && !busy
    Text("Die App prüft die Zertifikatskette und E-Mail-Adresse. Import ersetzt die bisherige Datei dieses Kontos.")
    Text(revocationNotice, color = MaterialTheme.colorScheme.error)
    TextButton({ state.select(a, true, "") }, enabled = usable && state.launch != null) {
        Text("Eigene PKCS#12-Datei auswählen")
    }
    if (!ownOnly) TextButton({ state.select(a, false, recipient) },
        enabled = usable && validRecipient(recipient) && state.launch != null) {
        Text("Empfängerzertifikat auswählen")
    }
    SmimePassword(password) { password = it }
    if (uri != null) {
        val own = state.own
        Text(if (own) "Identität für ${a.email}" else "Zertifikat für $recipient")
        TextButton({
            perform({ keys, pass ->
                keys.import(a, uri, own, recipient, pass)
                "Zertifikat geprüft und gespeichert."
            }, {
                notice = it
                state.selected = null
            })
        }, enabled = usable && (!own || password.isNotEmpty())) { Text("Import bestätigen") }
    }
    if (state.owner == a && state.notice.isNotEmpty()) Text(state.notice)
    if (notice.isNotEmpty()) Text(notice)
    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    action(usable, ::perform)
}

@Composable
internal fun SmimeCompose(a: Account, body: String, enabled: Boolean, recipient: String, change: (String) -> Unit) {
    var expanded by remember(a) { mutableStateOf(false) }
    val state = viewModel<SmimeSelection>()
    if (Smime.protectedBody(body)) {
        Text("S/MIME vorbereitet. Text und Empfänger unverändert lassen. Nur der Nachrichtentext ist geschützt.")
        return
    }
    TextButton({ expanded = !expanded }, enabled = enabled) { Text("S/MIME") }
    if (expanded || state.owner == a && state.selected != null) {
        Text("Nur Text, ein Empfänger. Betreff bleibt sichtbar. Verschlüsselte Kopien kann nur der Empfänger öffnen.")
        val latestBody by rememberUpdatedState(body)
        val latestRecipient by rememberUpdatedState(recipient)
        SmimeActions(a, recipient, enabled, false) { available, perform ->
            val canRun = available && validRecipient(recipient) && body.isNotBlank()
            val apply: (String) -> Unit = {
                if (body == latestBody && recipient == latestRecipient) change(it)
            }
            TextButton({
                perform({ keys, pass ->
                    Smime.prepare(body, a.email, recipient, keys.identity(a, pass), null, a)
                }, apply)
            }, enabled = canRun) { Text("S/MIME signieren") }
            TextButton({
                perform({ keys, _ ->
                    Smime.prepare(body, a.email, recipient, null, keys, a)
                }, apply)
            }, enabled = canRun) { Text("S/MIME verschlüsseln") }
        }
    }
}

@Composable
internal fun SmimeReader(a: Account, body: String, from: String) {
    if (!Smime.protectedBody(body)) return
    key(a, body, from) {
        if (Smime.encrypted(body)) {
            var result by remember { mutableStateOf<String?>(null) }
            Text("S/MIME · Verschlüsselt")
            SmimeActions(a, "", true, true) { available, perform ->
                TextButton({
                    result = null
                    perform({ keys, pass -> Smime.open(body, from, keys.identity(a, pass)) }, { result = it })
                }, enabled = available) { Text("Entschlüsseln") }
            }
            result?.let { text ->
                Text("Entschlüsselt · Absender ungeprüft")
                Text(text)
            }
        } else SignedText(body, from)
    }
}

@Composable
private fun SignedText(body: String, from: String) {
    val scope = rememberCoroutineScope()
    var result by remember { mutableStateOf<CheckedText?>(null) }
    var failed by remember { mutableStateOf(false) }
    var checking by remember { mutableStateOf(false) }
    if (result == null) {
        Text(if (checking) "S/MIME · Prüfung läuft" else "S/MIME · Signatur ungeprüft")
        Text(revocationNotice, color = MaterialTheme.colorScheme.error)
    }
    TextButton({
        if (!checking) {
            checking = true
            failed = false
            result = null
            scope.launch {
                try {
                    result = withContext(Dispatchers.IO) { Smime.signedText(body, from) }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    failed = true
                } finally {
                    checking = false
                }
            }
        }
    }, enabled = !checking) { Text("Absender und Signatur prüfen") }
    if (failed) Text("Signatur oder Absender konnte nicht bestätigt werden.", color = MaterialTheme.colorScheme.error)
    result?.let { checked ->
        Text(checked.notice)
        Text(checked.text)
    }
}
