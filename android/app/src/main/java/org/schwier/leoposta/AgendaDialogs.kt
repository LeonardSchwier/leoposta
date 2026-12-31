package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun AgendaGoTo(focus: LocalDate, close: () -> Unit, choose: (LocalDate) -> Unit) {
    var value by remember { mutableStateOf(focus.toString()) }
    val parsed = remember(value) {
        runCatching { LocalDate.parse(value) }.getOrNull()?.takeIf { it.year in 1..9999 && it.toString() == value }
    }
    AlertDialog(
        onDismissRequest = close,
        title = { Text("Zu Datum") },
        text = {
            OutlinedTextField(value, { value = it.take(32) }, label = { Text("Datum (JJJJ-MM-TT)") },
                singleLine = true, isError = parsed == null && value.length == 10,
                supportingText = { if (parsed == null) Text("Gültiges Datum eingeben") })
        },
        confirmButton = { TextButton(enabled = parsed != null, onClick = { parsed?.let(choose) }) { Text("Anzeigen") } },
        dismissButton = { TextButton(onClick = close) { Text("Abbrechen") } }
    )
}

@Composable
internal fun AgendaDayList(
    date: LocalDate, entries: List<AgendaItem>, editable: Boolean, close: () -> Unit,
    select: (LocalDate) -> Unit, open: (AgendaItem) -> Unit, create: (LocalDate, Int) -> Unit
) {
    AlertDialog(
        onDismissRequest = close,
        title = { Text(date.format(agendaDay)) },
        text = {
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 360.dp)) {
                if (entries.isEmpty()) item { Text("Keine Termine an diesem Tag") }
                items(entries) { AgendaEntry(it, open) }
                item { TextButton(enabled = editable, onClick = { create(date, 9) }) { Text("Neuer Termin") } }
            }
        },
        confirmButton = { TextButton(onClick = { select(date) }) { Text("Zum Tag") } },
        dismissButton = { TextButton(onClick = close) { Text("Schließen") } }
    )
}

private val detailed = DateTimeFormatter.ofPattern("dd.MM.uuuu HH:mm:ss", Locale.GERMANY)

@Composable
internal fun AgendaDetails(
    item: AgendaItem, writable: Boolean, login: DavLogin, zone: ZoneId, close: () -> Unit,
    edit: (DavResource, LocalDate?, Boolean) -> Unit, change: (AgendaItem, Int, Int, Boolean) -> Unit
) {
    val row = item.row
    val doc = item.occurrence.document
    val series = row.document.eventSeries
    val canEdit = writable && row.editableIn(login)
    val canShift = canEdit && AgendaShift.canShift(item, zone)
    val canEditOne by produceState(false, canEdit, row, item.occurrence.original) {
        if (canEdit) value = withContext(Dispatchers.Default) {
            runCatching {
                row.document.canEditOccurrence() && row.document.instance(item.occurrence.original).writable
            }.getOrDefault(false)
        }
    }
    AlertDialog(
        onDismissRequest = close,
        title = { Text("Termin") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(item.title(), style = MaterialTheme.typography.titleMedium)
                if (item.allDay) {
                    val last = item.end.toLocalDate().minusDays(1)
                    Text("Ganztägig")
                    Text(item.start.toLocalDate().format(agendaDay))
                    if (last != item.start.toLocalDate()) Text("bis " + last.format(agendaDay))
                } else {
                    Text(item.start.format(detailed) + (item.startOffset?.let { " " + it.id } ?: ""))
                    Text("bis " + item.end.format(detailed) + (item.endOffset?.let { " " + it.id } ?: ""))
                    Text(zone.id, style = MaterialTheme.typography.bodySmall)
                }
                for (field in listOf("LOCATION", "DESCRIPTION")) {
                    doc.field(field).takeIf { it.isNotBlank() }?.let { Text(it) }
                }
                DavJoin(doc)
                if (canEdit) {
                    HorizontalDivider()
                    if (canEditOne) {
                        TextButton(onClick = { edit(row, item.occurrence.original, false) }) { Text("Diesen ändern") }
                        TextButton(onClick = { edit(row, item.occurrence.original, true) }) { Text("Diesen löschen") }
                    }
                    TextButton(onClick = { edit(row, null, false) }) {
                        Text(if (series) "Serie bearbeiten" else "Bearbeiten")
                    }
                    if (canShift) {
                        Text("Im Zeitraster zum Verschieben gedrückt halten. Am unteren Griff die Dauer ändern.",
                            style = MaterialTheme.typography.bodySmall)
                        for (direction in listOf(-1, 1)) {
                            val delta = direction * 15
                            if (AgendaShift.changes(item, 0, delta, false, zone) != null) {
                                TextButton(onClick = { change(item, 0, delta, false) }) {
                                    Text(if (direction == 1) "15 Min. später" else "15 Min. früher")
                                }
                            }
                            if (AgendaShift.changes(item, 0, delta, true, zone) != null) {
                                TextButton(onClick = { change(item, 0, delta, true) }) {
                                    Text(if (direction == 1) "15 Min. länger" else "15 Min. kürzer")
                                }
                            }
                        }
                    }
                    TextButton(onClick = { edit(row, null, true) }) {
                        Text(if (series) "Serie löschen" else "Löschen", color = MaterialTheme.colorScheme.error)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = close) { Text("Schließen") } }
    )
}

@Composable
internal fun AgendaConfirmation(proposal: AgendaChange, close: () -> Unit, accept: () -> Unit) {
    val doc = proposal.item.row.document
    val fields = proposal.fields
    val start = fields["DTSTART"] ?: doc.field("DTSTART")
    val end = fields.getValue("DTEND")
    val source = AgendaStamp.read(doc.property("DTSTART")).zone
    AlertDialog(
        onDismissRequest = close,
        title = { Text(if (proposal.resize) "Dauer ändern?" else "Termin verschieben?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(proposal.item.title(), style = MaterialTheme.typography.titleMedium)
                Text("Neuer Zeitraum")
                Text(start)
                Text("bis $end")
                Text(if (start.endsWith('Z')) "UTC" else source?.id ?: "Ortszeit", style = MaterialTheme.typography.bodySmall)
            }
        },
        confirmButton = { Button(onClick = accept) { Text("Zeit übernehmen") } },
        dismissButton = { TextButton(onClick = close) { Text("Abbrechen") } }
    )
}
