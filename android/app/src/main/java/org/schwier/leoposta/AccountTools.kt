package org.schwier.leoposta

import android.app.Application
import android.content.Context
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.*
import java.io.ByteArrayOutputStream

internal class AccountFiles(application: Application) : AndroidViewModel(application) {
    var open: (() -> Unit)? = null
    var create: (() -> Unit)? = null
    var preview by mutableStateOf(emptyList<AccountAddition>())
    var feedback by mutableStateOf("")
    var busy by mutableStateOf(false)
    var pending by mutableStateOf<Pair<Uri, Boolean>?>(null)
    var exportText: String? = null

    fun complete(uri: Uri?, writing: Boolean) {
        if (uri == null) {
            exportText = null
            return
        }
        pending = uri to writing
    }

    fun perform(uri: Uri, writing: Boolean) {
        pending = null
        val text = if (writing) exportText ?: return else null
        exportText = null
        busy = true
        viewModelScope.launch {
            try {
                require(uri.scheme == "content")
                val resolver = getApplication<Application>().contentResolver
                if (text == null) {
                    preview = withContext(Dispatchers.IO) {
                        checkNotNull(resolver.openInputStream(uri)).use { input ->
                            val bytes = ByteArrayOutputStream()
                            val buffer = ByteArray(8192)
                            while (true) {
                                val size = input.read(buffer)
                                if (size == -1) break
                                require(size > 0 && bytes.size() + size <= AccountSettings.LIMIT)
                                bytes.write(buffer, 0, size)
                            }
                            AccountSettings.preview(bytes.toByteArray().decodeToString(throwOnInvalidSequence = true), allowStartTls = true)
                        }
                    }
                    feedback = if (preview.isEmpty()) "Keine unterstützten Konten gefunden."
                        else "Unterstützte Konten: ${preview.size}. Andere Einstellungen werden übersprungen."
                } else {
                    withContext(Dispatchers.IO) {
                        checkNotNull(resolver.openOutputStream(uri, "wt")).use { it.write(text.toByteArray()) }
                    }
                    feedback = "Kontoeinstellungen exportiert."
                }
            } catch (_: Exception) {
                feedback = if (text == null) "Datei nicht lesbar, zu groß oder ungültig."
                    else "Export fehlgeschlagen."
            } finally {
                busy = false
            }
        }
    }
}

@Composable
fun AccountPickers(unlocked: Boolean) {
    val files = viewModel<AccountFiles>()
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { files.complete(it, false) }
    val create = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) {
        files.complete(it, true)
    }
    DisposableEffect(files) {
        files.open = { open.launch(arrayOf("application/json", "text/plain", "application/octet-stream")) }
        files.create = { create.launch("leoposta-settings.json") }
        onDispose {
            files.open = null
            files.create = null
        }
    }
    LaunchedEffect(unlocked, files.pending) {
        if (unlocked) files.pending?.let { files.perform(it.first, it.second) }
    }
}

@Composable
internal fun AccountTools(accounts: List<Account>, save: (AccountAddition) -> Unit, close: () -> Unit) {
    val files = viewModel<AccountFiles>()
    val scope = rememberCoroutineScope()
    val context = LocalContext.current.applicationContext
    val client = viewModel<DavClient>()
    val grant = viewModel<DavFileSession>().access
    var checking by remember(accounts, grant) { mutableStateOf<Account?>(null) }
    var results by remember(accounts, grant) { mutableStateOf<Map<Account, List<String>>>(emptyMap()) }
    var chosen by remember { mutableStateOf<AccountAddition?>(null) }
    var colors by remember(accounts) { mutableStateOf<AccountColors?>(null) }
    var savingColor by remember { mutableStateOf(false) }
    LaunchedEffect(accounts) { colors = loadAccountColors(context, accounts) }
    val palette = colors
    val busy = files.busy || checking != null || savingColor
    fun leave() {
        files.preview = emptyList()
        files.feedback = ""
        close()
    }
    BackHandler { if (!files.busy && !savingColor) leave() }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp)) {
        TextButton(::leave, enabled = !files.busy && !savingColor) { Text("Zurück") }
        Text("Kontoeinstellungen", style = MaterialTheme.typography.headlineSmall)
        Text("Übertragen werden E-Mail-Adressen, Kontofarben und die Server, Ports und TLS-Einstellungen für IMAP und SMTP. Der Benutzername entspricht der E-Mail-Adresse. Passwörter werden bei der Einrichtung neu eingegeben.")
        if (accounts.isNotEmpty()) {
            OutlinedButton({
                try {
                    files.exportText = AccountSettings.export(accounts, checkNotNull(palette).choices)
                    checkNotNull(files.create).invoke()
                } catch (_: Exception) {
                    files.exportText = null
                    files.feedback = "Export nicht möglich. Serverangaben prüfen."
                }
            }, enabled = !busy && palette != null && palette.unavailable.isEmpty()) { Text("Alle Konten exportieren") }
            if (palette != null && palette.unavailable.isNotEmpty()) {
                Text("Mindestens eine Kontofarbe ist nicht lesbar. Für den Export die Kontoeinstellungen erneut öffnen.",
                    color = MaterialTheme.colorScheme.error)
            }
        }
        OutlinedButton({
            files.preview = emptyList()
            files.feedback = ""
            try {
                checkNotNull(files.open).invoke()
            } catch (_: Exception) {
                files.feedback = "Dateiauswahl nicht verfügbar."
            }
        }, enabled = !busy) { Text("Einstellungsdatei öffnen") }
        if (files.busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (files.feedback.isNotEmpty()) Text(files.feedback)
        for (entry in files.preview) {
            val candidate = entry.account
            val exists = accounts.any { it.email.equals(candidate.email, true) }
            Text(candidate.email)
            if (exists) Text("Bereits eingerichtet. Server und Passwort bleiben erhalten.")
            else TextButton({ chosen = entry }, enabled = !busy) { Text("Einrichtung prüfen") }
        }
        HorizontalDivider()
        Text("Kontozustand", style = MaterialTheme.typography.titleLarge)
        Text("Prüft Anmeldungen, DAV-Dienste und den Stand der lokalen Kopien. Die Prüfung sendet keine E-Mail und überträgt keine Änderungen.")
        for ((position, account) in accounts.withIndex()) {
            Text(account.email, style = MaterialTheme.typography.titleMedium)
            if (palette == null) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
            } else if (account in palette.unavailable) {
                Text("Kontofarbe nicht lesbar", color = MaterialTheme.colorScheme.error)
            } else {
                AccountColorPicker(position, account.email, palette.choices[account], !busy) { value ->
                    if (!savingColor) {
                        savingColor = true
                        scope.launch {
                            try {
                                withContext(Dispatchers.IO) { DraftStore(context).setColor(account, value) }
                            } catch (e: CancellationException) {
                                throw e
                            } catch (_: Exception) {
                                files.feedback = "Kontofarbe konnte nicht gespeichert werden."
                            } finally {
                                colors = loadAccountColors(context, accounts)
                                savingColor = false
                            }
                        }
                    }
                }
            }
            if (checking == account) LinearProgressIndicator(Modifier.fillMaxWidth())
            for (line in results[account].orEmpty()) Text(line)
            TextButton({
                if (grant != null && checking == null) {
                    checking = account
                    results = results - account
                    scope.launch {
                        try {
                            val report = withContext(Dispatchers.IO) {
                                val job = currentCoroutineContext()
                                accountStatus(context, account, client) {
                                    job.ensureActive()
                                    grant.checkActive()
                                }
                            }
                            grant.checkActive()
                            results = results + (account to report)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            grant.checkActive()
                            results = results + (account to listOf("Konto nicht verfügbar. Einstellungen erneut öffnen."))
                        } finally {
                            checking = null
                        }
                    }
                }
            }, enabled = !busy && grant != null) {
                Text(if (account in results) "Erneut prüfen" else "Verbindung prüfen")
            }
        }
    }
    val entry = chosen
    if (entry != null) {
        val candidate = entry.account
        var password by remember(candidate) { mutableStateOf("") }
        AlertDialog(onDismissRequest = { chosen = null },
            title = { Text("Neues Konto importieren?") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Diese Server erhalten bei der Anmeldung das Passwort für ${candidate.email}:")
                    Text("Kontofarbe · " + (entry.color?.label ?: "Automatisch"))
                    Text("IMAP · ${candidate.imap}:${candidate.imapPort} · ${if (candidate.imapTls) "TLS" else "STARTTLS"}")
                    Text("SMTP · ${candidate.smtp}:${candidate.smtpPort} · ${if (candidate.smtpTls) "TLS" else "STARTTLS"}")
                    if (!sameMailDomain(candidate.email, candidate.imap) || !sameMailDomain(candidate.email, candidate.smtp)) {
                        Text("Achtung: Server außerhalb der E-Mail-Domain. Bitte vor dem Import prüfen.",
                            color = MaterialTheme.colorScheme.error)
                    }
                    OutlinedTextField(password, { password = it }, singleLine = true,
                        label = { Text("Passwort neu eingeben") },
                        visualTransformation = PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                }
            },
            confirmButton = {
                TextButton({
                    val account = candidate.copy(password = password)
                    password = ""
                    chosen = null
                    files.preview = emptyList()
                    files.feedback = ""
                    save(entry.copy(account = account))
                }, enabled = password.isNotBlank() && accounts.none { it.email.equals(candidate.email, true) }) {
                    Text("Importieren")
                }
            },
            dismissButton = { TextButton({ chosen = null }) { Text("Abbrechen") } })
    }
}
