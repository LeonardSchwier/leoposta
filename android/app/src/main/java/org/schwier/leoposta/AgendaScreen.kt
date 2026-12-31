package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext

private fun AgendaMode.label() = when (this) {
    AgendaMode.Month -> "Monat"
    AgendaMode.Week -> "Woche"
    AgendaMode.Day -> "Tag"
    AgendaMode.Agenda -> "Agenda"
    AgendaMode.Year -> "Jahr"
}

private fun AgendaMode.period(focus: LocalDate, days: List<LocalDate>) = when (this) {
    AgendaMode.Month -> focus.format(agendaMonth)
    AgendaMode.Day -> focus.format(agendaDay)
    AgendaMode.Year -> focus.year.toString()
    else -> "${days.first()} – ${days.last()}"
}

@Composable
private fun AgendaNavigation(
    focus: LocalDate, mode: AgendaMode, days: List<LocalDate>, enabled: Boolean, canCreate: Boolean,
    close: () -> Unit, refresh: () -> Unit, go: () -> Unit, choose: (LocalDate) -> Unit,
    select: (AgendaMode) -> Unit, create: (LocalDate, Int) -> Unit
) {
    Row(Modifier.horizontalScroll(rememberScrollState())) {
        TextButton(onClick = close, enabled = enabled) { Text("Zur Kalenderliste") }
        TextButton(onClick = { choose(LocalDate.now()) }, enabled = enabled) { Text("Heute") }
        TextButton(onClick = go, enabled = enabled) { Text("Zu Datum") }
        TextButton(onClick = refresh, enabled = enabled) { Text("Neu abrufen") }
        TextButton(onClick = { create(focus, 9) }, enabled = canCreate) { Text("Neuer Termin") }
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        val before = AgendaDates.step(focus, mode, -1)
        val after = AgendaDates.step(focus, mode, 1)
        IconButton(onClick = { choose(before) }, enabled = enabled && before != focus,
            modifier = Modifier.semantics { contentDescription = "Vorheriger Zeitraum" }) {
            Text("‹", style = MaterialTheme.typography.headlineSmall)
        }
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            Text(mode.period(focus, days), style = MaterialTheme.typography.titleMedium, maxLines = 2,
                overflow = TextOverflow.Ellipsis)
        }
        IconButton(onClick = { choose(after) }, enabled = enabled && after != focus,
            modifier = Modifier.semantics { contentDescription = "Nächster Zeitraum" }) {
            Text("›", style = MaterialTheme.typography.headlineSmall)
        }
    }
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        for (option in AgendaMode.entries) {
            FilterChip(selected = mode == option, onClick = { select(option) }, label = { Text(option.label()) },
                enabled = enabled)
        }
    }
}

@Composable
internal fun AgendaScreen(
    login: DavLogin, rows: List<DavResource>, loaded: Boolean, editable: Boolean, busy: Boolean,
    feedback: String, review: Boolean, confirmReview: (() -> Unit)?, close: () -> Unit, refresh: () -> Unit,
    newEvent: (Map<String, String>) -> Unit, edit: (DavResource, LocalDate?, Boolean) -> Unit,
    submit: (AgendaChange) -> Unit
) {
    var focus by remember(login) { mutableStateOf(LocalDate.now()) }
    var mode by remember(login) { mutableStateOf(AgendaMode.Month) }
    var jumping by remember(login) { mutableStateOf(false) }
    var hint by remember(login) { mutableStateOf("") }
    val zone = ZoneId.systemDefault()
    val days = remember(focus, mode) { AgendaDates.days(focus, mode) }
    val available = editable && !busy && loaded
    BackHandler { if (!busy) close() }
    fun choose(date: LocalDate) {
        if (busy || date.year !in 1..9999) return
        hint = ""
        focus = date
    }
    fun select(date: LocalDate) {
        if (busy || date.year !in 1..9999) return
        choose(date)
        mode = AgendaMode.Day
    }
    fun create(date: LocalDate, hour: Int) {
        if (!available) return
        val wall = date.atTime(hour, 0)
        if (!wall.unambiguous(zone) || !wall.plusHours(1).unambiguous(zone) || wall.plusHours(1).year > 9999) {
            hint = "Bitte eine eindeutige Start- und Endzeit wählen."
            return
        }
        choose(date)
        newEvent(AgendaShift.defaults(date, hour))
    }
    if (jumping) AgendaGoTo(focus, { jumping = false }) {
        jumping = false
        choose(it)
    }
    Column(Modifier.fillMaxSize()) {
        AgendaNavigation(focus, mode, days, !busy, available, close, refresh, { jumping = true }, ::choose, {
            mode = it
            hint = ""
        }, ::create)
        if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (feedback.isNotBlank()) Text(feedback, style = MaterialTheme.typography.bodyMedium)
        if (review) {
            Text("Speicherung unklar. Bitte die neuesten Termine prüfen.", color = MaterialTheme.colorScheme.error)
            if (confirmReview != null) {
                TextButton(onClick = confirmReview, enabled = !busy) { Text("Ergebnis geprüft") }
            }
        }
        if (hint.isNotEmpty()) Text(hint, color = MaterialTheme.colorScheme.error)
        if (!loaded) {
            if (!busy) Button(onClick = refresh) { Text("Kalender erneut laden") }
        } else key(login, rows, days, zone, mode) {
            val result by produceState<AgendaProjection?>(null) {
                value = withContext(Dispatchers.Default) {
                    val context = currentCoroutineContext()
                    try {
                        AgendaProjection.build(rows, days, zone) { context.ensureActive() }
                    } catch (cancelled: CancellationException) {
                        throw cancelled
                    } catch (_: Exception) {
                        AgendaProjection(emptyMap(), true)
                    }
                }
            }
            val projection = result
            if (projection == null) {
                LinearProgressIndicator(Modifier.fillMaxWidth())
            } else {
                if (projection.incomplete) {
                    Text("Einige Termine fehlen hier. Bitte auch die Kalenderliste prüfen.",
                        style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                }
                var detail by remember { mutableStateOf<AgendaItem?>(null) }
                var dateList by remember { mutableStateOf<LocalDate?>(null) }
                var proposal by remember { mutableStateOf<AgendaChange?>(null) }
                fun open(item: AgendaItem) {
                    if (busy) return
                    hint = ""
                    dateList = null
                    detail = item
                }
                fun propose(item: AgendaItem, dayDelta: Int, minutes: Int, resize: Boolean) {
                    if (!available || proposal != null || !item.row.editableIn(login)) return
                    val next = AgendaChange.prepare(item, dayDelta, minutes, resize, zone)
                    detail = null
                    if (next != null && next.current(login, rows, ZoneId.systemDefault())) {
                        proposal = next
                        hint = ""
                    } else hint = "Diese Zeitänderung ist nicht möglich."
                }
                dateList?.let { date ->
                    AgendaDayList(date, projection.days[date].orEmpty(), available, { dateList = null },
                        { dateList = null; select(it) }, ::open, { day, hour -> dateList = null; create(day, hour) })
                }
                detail?.let { item ->
                    AgendaDetails(item, available, login, zone, { detail = null }, { row, day, remove ->
                        if (detail === item) {
                            detail = null
                            edit(row, day, remove)
                        }
                    }, ::propose)
                }
                proposal?.let { selected ->
                    AgendaConfirmation(selected, { proposal = null }) {
                        if (proposal === selected && available) {
                            proposal = null
                            submit(selected)
                        }
                    }
                }
                Box(Modifier.weight(1f).fillMaxWidth()) {
                    when (mode) {
                        AgendaMode.Month -> AgendaMonthPage(focus, days, projection, ::choose, ::select, ::open, available, ::create)
                        AgendaMode.Year -> AgendaYearPage(focus, projection, ::select)
                        AgendaMode.Agenda -> AgendaListPage(projection, ::select, ::open)
                        AgendaMode.Week, AgendaMode.Day -> AgendaGrid(focus, days, projection, available, login, zone, ::open,
                            { if (!busy) dateList = it }, ::create, ::propose)
                    }
                }
            }
        }
    }
}
