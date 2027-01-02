package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

@Composable
internal fun ContactMailDialog(a: Account, doc: DavDocument, close: () -> Unit, open: (ContactMailHit) -> Boolean) {
    var result by remember(a, doc) { mutableStateOf<ContactMailResult?>(null) }
    var failed by remember(a, doc) { mutableStateOf(false) }
    var blocked by remember(a, doc) { mutableStateOf(false) }
    val addresses = remember(doc) { contactAddresses(doc) }
    LaunchedEffect(a, doc) {
        try {
            result = withContext(Dispatchers.IO) { contactMail(a, addresses) { ensureActive() } }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = true
        }
    }
    AlertDialog(
        onDismissRequest = close,
        title = {
            Text("E-Mails mit " + doc.field("FN").ifBlank { addresses.first() },
                maxLines = 2, overflow = TextOverflow.Ellipsis)
        },
        text = {
            val current = result
            Column {
                if (blocked) Text("Bitte den laufenden Vorgang abwarten.", color = MaterialTheme.colorScheme.error)
                when {
                    failed -> Text("E-Mails konnten nicht abgerufen werden. Bitte die Verbindung prüfen.")
                    current == null -> {
                        LinearProgressIndicator(Modifier.fillMaxWidth())
                        Text("Ordner werden durchsucht …")
                    }
                    else -> LazyColumn(Modifier.fillMaxWidth().heightIn(max = 460.dp)) {
                        item {
                            if (doc.values("EMAIL").size > 10) Text("Die Suche nutzt bis zu zehn gültige Adressen.")
                            Text(when {
                                current.total == 0 && current.failed.isEmpty() -> "Keine passenden E-Mails"
                                current.total > current.hits.size -> "Neueste ${current.hits.size} von ${current.total} Treffern"
                                current.total == 1 -> "1 Treffer"
                                else -> "${current.total} Treffer"
                            })
                            if (current.failed.isNotEmpty()) Text("Suche unvollständig. Verbindung, Ordner oder Suchlimit prüfen.",
                                color = MaterialTheme.colorScheme.error)
                        }
                        items(current.failed) { folder -> Text(folder) }
                        items(current.hits) { hit ->
                            val mail = hit.letter
                            HorizontalDivider()
                            TextButton(onClick = { blocked = !open(hit) }, modifier = Modifier.fillMaxWidth()) {
                                Column(Modifier.fillMaxWidth().padding(vertical = 4.dp)) {
                                    Text(mail.subject.ifBlank { "(Kein Betreff)" }, style = MaterialTheme.typography.titleSmall,
                                        maxLines = 2, overflow = TextOverflow.Ellipsis)
                                    Text(mail.from, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    val date = if (mail.date == 0L) "" else " · " + DateFormat.getDateInstance().format(Date(mail.date))
                                    Text(hit.folder + date, style = MaterialTheme.typography.labelSmall)
                                }
                            }
                        }
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = close) { Text("Schließen") } }
    )
}
