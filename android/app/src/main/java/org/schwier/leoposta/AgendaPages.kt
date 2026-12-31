package org.schwier.leoposta

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.TextStyle
import java.util.Locale

internal val agendaDay = DateTimeFormatter.ofPattern("EEE, dd.MM.yyyy", Locale.GERMANY)
internal val agendaMonth = DateTimeFormatter.ofPattern("MMMM uuuu", Locale.GERMANY)
internal val agendaTime = DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT)

internal fun agendaCount(date: LocalDate, size: Int) =
    "$date · $size " + if (size == 1) "Termin" else "Termine"

internal fun AgendaItem.title() = occurrence.document.field("SUMMARY").ifBlank { "Ohne Titel" }

internal fun AgendaItem.clockRange(): String {
    if (allDay) return "Ganztägig"
    val first = if (start.toLocalDate() < date) "00:00" else start.format(agendaTime) +
        (startOffset?.let { " " + it.id } ?: "")
    val last = if (end.toLocalDate() > date) "24:00" else end.format(agendaTime) +
        (endOffset?.let { " " + it.id } ?: "")
    return if (start == end && startOffset == endOffset) first else "$first–$last"
}

internal fun AgendaItem.description() = "$date · " + clockRange() + " · " + title()

@Composable
internal fun AgendaEntry(item: AgendaItem, open: (AgendaItem) -> Unit) {
    val ink = MaterialTheme.colorScheme
    val accent = if (item.allDay) ink.tertiary else ink.primary
    Row(Modifier.fillMaxWidth().heightIn(min = 52.dp).clickable { open(item) }.padding(vertical = 7.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.width(4.dp).height(32.dp).clip(RoundedCornerShape(2.dp)).background(accent))
        Column(Modifier.weight(1f).padding(horizontal = 10.dp)) {
            Text(item.title(), style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(item.clockRange(), style = MaterialTheme.typography.bodySmall, color = ink.onSurfaceVariant)
        }
    }
}

@Composable
internal fun AgendaMonthPage(
    focus: LocalDate, days: List<LocalDate>, projection: AgendaProjection,
    choose: (LocalDate) -> Unit, detail: (LocalDate) -> Unit, open: (AgendaItem) -> Unit,
    canCreate: Boolean, create: (LocalDate, Int) -> Unit
) {
    val entries = projection.days[focus].orEmpty()
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            MonthCells(focus, days, projection) { if (it == focus) detail(it) else choose(it) }
            HorizontalDivider()
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text(focus.format(agendaDay), Modifier.weight(1f), style = MaterialTheme.typography.titleSmall)
                TextButton(enabled = canCreate, onClick = { create(focus, 9) }) { Text("Neu") }
                TextButton(onClick = { detail(focus) }) { Text("Zum Tag") }
            }
        }
        if (entries.isEmpty()) item { Text("Keine Termine an diesem Tag") }
        items(entries) { AgendaEntry(it, open) }
    }
}

@Composable
private fun MonthCells(
    focus: LocalDate, dates: List<LocalDate?>, projection: AgendaProjection, choose: (LocalDate) -> Unit
) {
    val today = LocalDate.now()
    val scheme = MaterialTheme.colorScheme
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val width = maxOf(48.dp, maxWidth / 7)
        Column(Modifier.horizontalScroll(rememberScrollState())) {
            Row {
                for (day in java.time.DayOfWeek.values()) {
                    Box(Modifier.width(width).heightIn(min = 28.dp), contentAlignment = Alignment.Center) {
                        Text(day.getDisplayName(TextStyle.SHORT, Locale.GERMANY), style = MaterialTheme.typography.labelMedium,
                            color = scheme.onSurfaceVariant)
                    }
                }
            }
            dates.chunked(7).forEach { week ->
                Row {
                    for (date in week) {
                        val cell = Modifier.width(width).heightIn(min = 52.dp)
                        if (date == null || date.year !in 1..9999) {
                            Spacer(cell)
                            continue
                        }
                        val size = projection.days[date].orEmpty().size
                        val chosen = date == focus
                        val background = when {
                            chosen -> scheme.primary
                            date == today -> scheme.tertiaryContainer
                            size > 0 -> scheme.secondaryContainer
                            else -> scheme.surface
                        }
                        val foreground = when {
                            chosen -> scheme.onPrimary
                            date == today -> scheme.onTertiaryContainer
                            size > 0 -> scheme.onSecondaryContainer
                            date.month != focus.month -> scheme.onSurfaceVariant
                            else -> scheme.onSurface
                        }
                        Column(cell.clip(RoundedCornerShape(9.dp)).background(background)
                            .clickable(role = Role.Button) { choose(date) }
                            .semantics {
                                contentDescription = agendaCount(date, size)
                                selected = chosen
                            }, horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            Text(date.dayOfMonth.toString(), color = foreground, style = MaterialTheme.typography.titleSmall)
                            if (size > 0) Text(if (size > 99) "99+" else size.toString(), color = foreground,
                                style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun AgendaYearPage(focus: LocalDate, projection: AgendaProjection, choose: (LocalDate) -> Unit) {
    LazyColumn(Modifier.fillMaxSize()) {
        items(12) { month ->
            val start = focus.withDayOfYear(1).plusMonths(month.toLong())
            val cells = remember(start) {
                List<LocalDate?>(start.dayOfWeek.value - 1) { null } + List(start.lengthOfMonth()) { start.plusDays(it.toLong()) }
            }
            Text(start.format(agendaMonth), Modifier.padding(vertical = 12.dp), style = MaterialTheme.typography.titleMedium)
            MonthCells(focus, cells, projection, choose)
        }
    }
}

@Composable
internal fun AgendaListPage(projection: AgendaProjection, choose: (LocalDate) -> Unit, open: (AgendaItem) -> Unit) {
    if (projection.days.isEmpty()) {
        Text("Keine Termine in diesen 30 Tagen", Modifier.padding(vertical = 16.dp))
        return
    }
    LazyColumn(Modifier.fillMaxSize()) {
        for ((date, entries) in projection.days) {
            item {
                TextButton(onClick = { choose(date) }, modifier = Modifier.semantics {
                    contentDescription = agendaCount(date, entries.size)
                }) { Text(date.format(agendaDay)) }
            }
            items(entries) { AgendaEntry(it, open) }
            item { HorizontalDivider() }
        }
    }
}
