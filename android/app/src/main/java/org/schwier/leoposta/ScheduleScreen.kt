package org.schwier.leoposta

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ScheduleSend
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import java.text.DateFormat
import java.util.Calendar
import java.util.Date

@Composable
internal fun LaterButton(s: UiSession, enabled: Boolean) {
    val context = LocalContext.current
    IconButton(onClick = {
        val date = Calendar.getInstance().apply { add(Calendar.HOUR_OF_DAY, 1) }
        DatePickerDialog(context, { _, y, m, d ->
            TimePickerDialog(context, { _, hour, minute ->
                date.set(y, m, d, hour, minute, 0)
                date.set(Calendar.MILLISECOND, 0)
                if (date.timeInMillis <= System.currentTimeMillis() + 1000)
                    s.feedback = "Bitte einen Zeitpunkt in der Zukunft wählen."
                else s.schedule(date.timeInMillis)
            }, date.get(Calendar.HOUR_OF_DAY), date.get(Calendar.MINUTE), true).show()
        }, date.get(Calendar.YEAR), date.get(Calendar.MONTH), date.get(Calendar.DAY_OF_MONTH)).show()
    }, enabled = enabled) { Icon(Icons.Default.ScheduleSend, "Später senden") }
}

@Composable
internal fun ScheduleScreen(a: Account, close: () -> Unit) {
    val c = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    var entries by remember { mutableStateOf(emptyList<Scheduled>()) }
    var selected by remember { mutableStateOf<Scheduled?>(null) }
    var message by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    fun reload(remove: Scheduled? = null) {
        if (busy) return
        busy = true
        scope.launch {
            try {
                entries = withContext(Dispatchers.IO) {
                    if (remove != null) Outbox.cancel(c, a, remove.token, remove.draft.uncertain)
                    Outbox.list(c, a)
                }
                message = if (entries.isEmpty()) "Keine geplanten Nachrichten" else ""
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { message = "Status geändert oder nicht verfügbar. Bitte aktualisieren." }
            finally { busy = false }
        }
    }
    BackHandler { close() }
    LaunchedEffect(a) { reload() }
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(16.dp)) {
        Row { TextButton(close) { Text("Zurück") }; TextButton({ reload() }, enabled = !busy) { Text("Aktualisieren") } }
        Text("Geplanter Versand", style = MaterialTheme.typography.headlineSmall)
        Text("Android kann den Versand bei Energiesparmodus oder fehlender Verbindung verzögern.")
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        Text(message)
        LazyColumn {
            items(entries, key = { it.token }) { row ->
                val state = when {
                    row.due < 0 -> "Gesendet, aber Kopie fehlt."
                    row.draft.uncertain -> "Versand läuft oder ist unklar. Gesendet prüfen."
                    else -> DateFormat.getDateTimeInstance().format(Date(row.due))
                }
                ListItem(headlineContent = { Text(row.draft.subject) },
                    supportingContent = { Text(row.draft.to + "\n" + state) })
                TextButton({ selected = row }, enabled = !busy) {
                    Text(if (row.draft.uncertain) "Status entfernen" else "Versand abbrechen")
                }
                HorizontalDivider()
            }
        }
    }
    selected?.let { row ->
        AlertDialog(onDismissRequest = { selected = null },
            title = { Text("Eintrag entfernen?") },
            text = { Text(if (row.draft.uncertain) "Bereits versendete E-Mails werden nicht zurückgerufen."
                else "Die geplante Nachricht und ihre Anhänge werden vom Gerät gelöscht.") },
            confirmButton = { TextButton({ selected = null; reload(row) }) { Text("Entfernen") } },
            dismissButton = { TextButton({ selected = null }) { Text("Zurück") } })
    }
}
