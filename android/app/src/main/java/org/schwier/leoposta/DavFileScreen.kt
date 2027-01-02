package org.schwier.leoposta

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.*

private val DavKind.format get() = if (this == DavKind.Contact) "VCF" else "ICS"

@Composable
internal fun DavFilePickers(files: DavFileSession = viewModel()) {
    val ticket = files.picker ?: return
    key(ticket) {
        val cards = ticket.target.kind == DavKind.Contact
        val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
            files.complete(ticket, it?.toString())
        }
        val mime = if (cards) "text/vcard" else "text/calendar"
        val create = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(mime)) {
            files.complete(ticket, it?.toString())
        }
        LaunchedEffect(ticket) {
            if (files.launch(ticket)) {
                try {
                    if (ticket.writing) create.launch(if (cards) "Kontakte.vcf" else "Kalender.ics")
                    else open.launch(arrayOf("*/*"))
                } catch (_: RuntimeException) {
                    files.complete(ticket, null, failed = true)
                }
            }
        }
    }
}

@Composable
internal fun DavFileButton(account: Account, kind: DavKind, login: DavLogin, files: DavFileSession, enabled: Boolean) {
    OutlinedButton(onClick = {
        if (files.target == null) files.open(account, kind, login)
    }, enabled = enabled && files.target == null) {
        Text(kind.format + "-Datei")
    }
}

private class FileReply(val feedback: String = "", val plan: DavFilePlan? = null, val chooseDestination: Boolean = false)

@Composable
internal fun DavFileScreen(account: Account, target: DavFileTarget, files: DavFileSession, onClose: () -> Unit,
                           remote: (DavLogin, DavKind) -> DavFileRemote = { login, kind -> DavFileRemote(login, kind) }) {
    val grant = files.access ?: return
    val kind = target.kind
    val owner = LocalLifecycleOwner.current
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    val lifecycle = owner.lifecycle
    var started by remember(owner) { mutableStateOf(lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) }
    var login by remember(account, target) { mutableStateOf<DavLogin?>(null) }
    var loadFailed by remember(account, target) { mutableStateOf(false) }
    var preview by remember(account, target) { mutableStateOf<DavFilePlan?>(null) }
    var running by remember(account, target) { mutableStateOf<Job?>(null) }

    fun stop() {
        running?.cancel()
        files.interrupt(target)
        preview = null
    }

    DisposableEffect(lifecycle, target, account) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_START -> started = true
                Lifecycle.Event.ON_STOP -> {
                    started = false
                    login = null
                    stop()
                }
                else -> Unit
            }
        }
        lifecycle.addObserver(observer)
        onDispose {
            lifecycle.removeObserver(observer)
            stop()
        }
    }

    fun load(): DavLogin {
        grant.checkActive()
        val current = requireNotNull(Dav.load(context, account, kind))
        require(target.matches(account, current))
        return current
    }

    LaunchedEffect(account, target, started, grant) {
        if (!started) return@LaunchedEffect
        loadFailed = false
        try {
            login = withContext(Dispatchers.IO) { load() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            loadFailed = true
        }
    }

    fun perform(writing: Boolean, failure: String, progress: DavFileProgress? = null,
                action: CoroutineScope.(DavLogin) -> FileReply) {
        if (!started || grant !== files.access) return
        val expected = login ?: return
        val ticket = files.begin(target, writing, progress) ?: return
        preview = null
        running = scope.launch {
            try {
                val result = withContext(Dispatchers.IO) {
                    val current = load()
                    require(current == expected)
                    ensureActive()
                    grant.checkActive()
                    action(current)
                }
                if (files.finish(ticket, result.feedback)) {
                    preview = result.plan
                    if (result.chooseDestination) files.select(target, true)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: EmptyDavCollection) {
                files.finish(ticket, "Die Sammlung ist leer. Es wurde keine Datei exportiert.")
            } catch (_: Exception) {
                files.finish(ticket, failure)
            }
        }
    }

    val current = login
    LaunchedEffect(files.selection, current, started, grant) {
        if (current == null || !started) return@LaunchedEffect
        val file = files.claim(target, account, current, grant) ?: return@LaunchedEffect
        val uri = Uri.parse(file.uri)
        val resolver = context.contentResolver
        if (file.writing) {
            perform(true, "Export fehlgeschlagen. Die Zieldatei kann leer oder unvollständig sein.") { saved ->
                val data = remote(saved, kind).export()
                ensureActive()
                grant.checkActive()
                requireNotNull(resolver.openOutputStream(uri, "wt")).use { stream ->
                    ensureActive()
                    grant.checkActive()
                    stream.write(data)
                }
                FileReply("Export gespeichert.")
            }
        } else {
            perform(false, "Vorschau fehlgeschlagen. Datei, Größenlimit und Verbindung prüfen.") { saved ->
                val bytes = requireNotNull(resolver.openInputStream(uri)).use(::readDavFile)
                val parsed = DavFileCodec.parse(kind, bytes)
                ensureActive()
                grant.checkActive()
                FileReply(plan = remote(saved, kind).preview(parsed))
            }
        }
    }

    val plan = preview
    BackHandler { if (files.busy) stop() else onClose() }
    Column(Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)) {
        TextButton(onClick = onClose, enabled = !files.busy) { Text("Zurück") }
        Text(kind.label + " austauschen", style = MaterialTheme.typography.headlineSmall)
        Text(account.email)
        if (loadFailed) {
            Text("Sammlung nicht mehr verfügbar. Bitte den Zugang prüfen und erneut öffnen.")
        } else if (current == null || files.busy) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
            if (files.busy) TextButton(onClick = ::stop) { Text("Vorgang abbrechen") }
        } else {
            Text(current.url)
            if (files.feedback.isNotBlank()) Text(files.feedback)
            if (plan == null) {
                Text("UTF-8 bis 2 MiB und höchstens 500 neue Einträge. Vorhandene IDs werden übersprungen.")
                if (kind == DavKind.Contact) Text("vCard 3.0 oder 4.0, bis 64 KiB pro Kontakt.")
                else Text("Nur persönliche Termine. Einladungen und ungeeignete Alarme werden abgelehnt.")
                Button(onClick = { files.select(target, false) }, enabled = files.available) {
                    Text(kind.format + " importieren")
                }
                Text("Der Export lädt die gesamte Sammlung vom Server. Die Datei enthält unverschlüsselte Daten.")
                OutlinedButton(enabled = files.available, onClick = {
                    perform(false, "Keine vollständige Serverkopie. Verbindung und Größenlimit prüfen.") { saved ->
                        remote(saved, kind).export()
                        FileReply(chooseDestination = true)
                    }
                }) { Text(kind.format + " exportieren") }
            } else {
                Text("Import prüfen", style = MaterialTheme.typography.titleLarge)
                Text("${plan.count} neu · ${plan.skipped} übersprungen · ${plan.rejected} abgelehnt")
                for (reason in plan.reasons) Text(reason)
                Text("Neue Einträge werden auf dem angezeigten Server gespeichert. Bestehende bleiben erhalten.")
                Button(enabled = files.available && plan.count > 0, onClick = {
                    perform(true, "Import unterbrochen. Sammlung vor dem nächsten Versuch prüfen.", plan.progress) {
                        val result = plan.owner.submit(plan) {
                            ensureActive()
                            grant.checkActive()
                        }
                        val counts = result.counts()
                        FileReply(if (result.uncertain) "$counts. Weitere Speicherung unklar. Bitte auf dem Server prüfen." else counts)
                    }
                }) { Text("Auswahl importieren") }
                TextButton(onClick = { preview = null }) { Text("Auswahl verwerfen") }
            }
        }
    }
}
