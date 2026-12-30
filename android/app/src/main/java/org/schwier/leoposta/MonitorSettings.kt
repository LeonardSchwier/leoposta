package org.schwier.leoposta

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun MonitorSettings(a: Account, folders: List<String>, monitoring: Boolean, toggle: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var selected by remember(a) { mutableStateOf<Set<String>?>(null) }
    var paused by remember(a) { mutableStateOf(MonitorPlan.paused(context, a)) }
    var editing by remember(a) { mutableStateOf(false) }
    var saving by remember(a) { mutableStateOf(false) }
    var error by remember(a) { mutableStateOf("") }
    LaunchedEffect(a) {
        try {
            selected = withContext(Dispatchers.IO) { MonitorPlan.folders(context, a) }
        } catch (_: Exception) {
            error = "Ordnerauswahl konnte nicht geladen werden."
        }
    }
    Column {
        TextButton(onClick = toggle) {
            Text(if (monitoring) "Überwachung für alle Konten beenden" else "Mailüberwachung aktivieren")
        }
        if (!context.allowedMail()) {
            TextButton(onClick = {
                context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
            }) { Text("Benachrichtigungen in den Einstellungen zulassen") }
        }
        TextButton(onClick = { editing = true }, enabled = selected != null) {
            Text("Überwachte Ordner (${selected?.size ?: 0})")
        }
        if (paused) Text("Anmeldung fehlgeschlagen. Zugangsdaten prüfen und Ordnerauswahl erneut speichern.")
        if (error.isNotEmpty() && !editing) Text(error)
    }
    if (editing) {
        var choice by remember(a) { mutableStateOf(selected.orEmpty()) }
        AlertDialog(
            onDismissRequest = { if (!saving) editing = false },
            title = { Text("Ordner für ${a.email}") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Bis zu drei Ordner werden gleichzeitig überwacht. Weitere Ordner prüft Android regelmäßig.")
                    for (name in (listOf("INBOX") + folders + selected.orEmpty()).distinct()) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .toggleable(name in choice, enabled = !saving, role = Role.Checkbox) {
                                choice = if (it) choice + name else choice - name
                            }, verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(name in choice, onCheckedChange = null)
                            Text(name)
                        }
                    }
                    if (error.isNotEmpty()) Text(error)
                }
            },
            confirmButton = {
                TextButton(enabled = !saving, onClick = {
                    saving = true
                    scope.launch {
                        try {
                            withContext(Dispatchers.IO) { MonitorPlan.save(context, a, choice) }
                            paused = false
                            selected = choice
                            error = ""
                            editing = false
                            if (Vault.monitoring(context)) {
                                context.startForegroundService(Intent(context, MailMonitor::class.java))
                            }
                        } catch (_: Exception) {
                            error = "Ordnerauswahl konnte nicht übernommen werden."
                        } finally {
                            saving = false
                        }
                    }
                }) { Text("Speichern") }
            },
            dismissButton = {
                TextButton(enabled = !saving, onClick = { editing = false }) { Text("Abbrechen") }
            }
        )
    }
}
