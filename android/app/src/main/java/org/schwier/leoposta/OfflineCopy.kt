package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import java.time.ZonedDateTime
import javax.mail.Folder
import org.schwier.leoposta.Mail.lookup

@Composable
internal fun OfflineCopy(a: Account, folders: List<String>, close: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    var included by remember { mutableStateOf(setOf("INBOX")) }
    var months by remember { mutableIntStateOf(3) }
    var status by remember { mutableStateOf("") }
    var copying by remember { mutableStateOf<Job?>(null) }
    var paused by remember { mutableStateOf(false) }
    val running = copying != null
    BackHandler { close() }
    LazyColumn(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp)) {
        item {
            TextButton(close) { Text("Zurück") }
            Text("Offline lesen", style = MaterialTheme.typography.headlineSmall)
            Text("Kopiert Nachrichten mit Anhängen verschlüsselt auf dieses Gerät. Beim Verlassen stoppt die Kopie.")
            Row {
                for (n in listOf(3, 12, 0)) FilterChip(
                    selected = months == n, onClick = { months = n },
                    label = { Text(if (n == 0) "Alle" else "$n Monate") },
                    enabled = !running, modifier = Modifier.padding(end = 4.dp))
            }
            if (running) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
                Row {
                    TextButton({ paused = !paused }) { Text(if (paused) "Fortsetzen" else "Pause") }
                    TextButton({ copying?.cancel() }) { Text("Stoppen") }
                }
            } else Button(onClick = {
                paused = false
                copying = scope.launch {
                    var total = 0
                    var skipped = 0
                    val cache = Offline(context)
                    val cutoff = if (months == 0) Long.MIN_VALUE else
                        ZonedDateTime.now().minusMonths(months.toLong()).toInstant().toEpochMilli()
                    try {
                        for (name in included) {
                            status = "$name wird geladen …"
                            withContext(Dispatchers.IO) {
                                val entries = cache.list(a, name, 5000, durable = true)
                                check(!entries.cached)
                                if (entries.value.size == 5000) skipped++
                                Mail.opened(a, name, Folder.READ_ONLY) { box ->
                                    for (row in entries.value.filter { it.date >= cutoff }) {
                                        ensureActive()
                                        if (context.noBackupFilesDir.usableSpace < 256L * 1024 * 1024)
                                            throw java.io.IOException()
                                        try {
                                            cache.message(a, name, row.uid) { Mail.raw(box.lookup(row.uid).mimeStream) }
                                            total++
                                        } catch (e: javax.mail.MessagingException) {
                                            if (!box.isOpen) throw e
                                            skipped++
                                        }
                                        status = "$name · $total kopiert · $skipped übersprungen"
                                        if (paused) snapshotFlow { paused }.first { !it }
                                    }
                                }
                            }
                        }
                        status = "$total Nachrichten verfügbar · $skipped übersprungen oder begrenzt"
                    } catch (e: CancellationException) {
                        status = "Gestoppt · $total Nachrichten verfügbar"
                        throw e
                    } catch (_: Exception) {
                        status = "Unterbrochen · $total Nachrichten verfügbar. Speicher und Verbindung prüfen."
                    } finally {
                        copying = null
                    }
                }
            }) { Text("Jetzt kopieren") }
            Text(status)
            Text("Bis zu 5.000 Nachrichten pro Ordner und 2 MiB pro Nachricht.", style = MaterialTheme.typography.bodySmall)
        }
        items(folders) { name ->
            ListItem(headlineContent = { Text(name) }, leadingContent = {
                Checkbox(name in included, { included = if (it) included + name else included - name },
                    enabled = name != "INBOX" && !running)
            })
        }
    }
}
