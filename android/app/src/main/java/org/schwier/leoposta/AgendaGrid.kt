package org.schwier.leoposta

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGesturesAfterLongPress
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.time.LocalDate
import java.time.ZoneId
import kotlin.math.roundToInt

private val hourHeight = 104.dp
private const val gridEntries = 48
private const val gridLanes = 3

@Composable
internal fun AgendaGrid(
    focus: LocalDate, days: List<LocalDate>, projection: AgendaProjection,
    editable: Boolean, login: DavLogin, zone: ZoneId, open: (AgendaItem) -> Unit, showDate: (LocalDate) -> Unit,
    create: (LocalDate, Int) -> Unit, propose: (AgendaItem, Int, Int, Boolean) -> Unit
) {
    val horizontal = rememberScrollState()
    val density = LocalDensity.current
    val vertical = rememberScrollState(with(density) { (hourHeight * 7).roundToPx() })
    val week = days.size == 7
    val allDay = projection.days.values.any { entries -> entries.any { it.allDay } }
    val widest = projection.days.values.maxOfOrNull { list -> list.maxOfOrNull { it.lanes } ?: 1 } ?: 1
    val scheme = MaterialTheme.colorScheme
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val width = maxOf(maxWidth / days.size, if (week) 168.dp else 144.dp, 96.dp * minOf(widest, gridLanes))
        val pixels = with(density) { width.toPx() }
        LaunchedEffect(days, focus, pixels) {
            if (week) horizontal.scrollTo((days.indexOf(focus).coerceAtLeast(0) * pixels).roundToInt())
        }
        Column(Modifier.fillMaxHeight().horizontalScroll(horizontal)) {
            Row {
                for (day in days) {
                    val entries = projection.days[day].orEmpty()
                    val crowded = entries.size > gridEntries || entries.any { it.lanes > gridLanes }
                    val label = when {
                        crowded -> "Alle ${entries.size} anzeigen"
                        entries.size == 1 -> "1 Termin"
                        else -> "${entries.size} Termine"
                    }
                    Column(Modifier.width(width)) {
                        Column(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .background(if (day == focus) scheme.primaryContainer else scheme.surfaceVariant)
                            .clickable(role = Role.Button) { showDate(day) }
                            .semantics { contentDescription = agendaCount(day, entries.size) },
                            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                            Text(day.format(agendaDay), style = MaterialTheme.typography.labelLarge)
                            Text(label, style = MaterialTheme.typography.labelSmall)
                        }
                    }
                }
            }
            if (allDay) {
                Row {
                    for (day in days) {
                        val entries = projection.days[day].orEmpty().filter { it.allDay }
                        val first = entries.firstOrNull()
                        Box(Modifier.width(width).heightIn(min = 48.dp).padding(horizontal = 2.dp)) {
                            if (first != null) {
                                val more = if (entries.size > 1) " · +${entries.size - 1}" else ""
                                Box(Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(8.dp))
                                    .background(scheme.tertiaryContainer)
                                    .clickable(role = Role.Button) { if (entries.size > 1) showDate(day) else open(first) }
                                    .semantics { contentDescription = first.description() + more }.padding(horizontal = 8.dp),
                                    contentAlignment = Alignment.CenterStart) {
                                    Text(first.title() + more, color = scheme.onTertiaryContainer,
                                        style = MaterialTheme.typography.labelLarge, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                }
                            }
                        }
                    }
                }
            }
            Row(Modifier.weight(1f).verticalScroll(vertical)) {
                for (day in days) {
                    val entries = projection.days[day].orEmpty()
                    Box(Modifier.width(width).height(hourHeight * 24)) {
                        Column {
                            for (hour in 0..23) {
                                val wall = day.atTime(hour, 0)
                                val enabled = editable && day.year in 1..9999 && wall.plusHours(1).year <= 9999 &&
                                    wall.unambiguous(zone) && wall.plusHours(1).unambiguous(zone)
                                val time = wall.format(agendaTime)
                                Box(Modifier.fillMaxWidth().height(hourHeight)
                                    .clickable(enabled = enabled, role = Role.Button) { create(day, hour) }
                                    .semantics { contentDescription = "Termin am $day um $time" }) {
                                    HorizontalDivider(color = scheme.outlineVariant)
                                    Text(time, Modifier.padding(4.dp), color = scheme.onSurfaceVariant,
                                        style = MaterialTheme.typography.labelSmall)
                                    HorizontalDivider(Modifier.align(Alignment.Center), color = scheme.outlineVariant.copy(alpha = 0.4f))
                                }
                            }
                        }
                        val left = if (week) 40.dp else 48.dp
                        for (item in entries.asSequence().filterNot { it.allDay }.take(gridEntries)) {
                            if (item.lanes !in 1..gridLanes) continue
                            val lane = (width - left) / item.lanes
                            val top = minOf(item.top, 1410)
                            val size = maxOf(30, item.height + item.top - top)
                            val controllable = remember(editable, login, item, zone) {
                                editable && item.row.editableIn(login) && AgendaShift.canShift(item, zone)
                            }
                            AgendaBlock(item, controllable, week, width, open, propose, Modifier
                                .offset(left + lane * item.lane, hourHeight * (top / 60f))
                                .width(lane).height(hourHeight * (size / 60f)))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun AgendaBlock(
    item: AgendaItem, controllable: Boolean, week: Boolean, width: Dp, open: (AgendaItem) -> Unit,
    propose: (AgendaItem, Int, Int, Boolean) -> Unit, modifier: Modifier
) {
    val density = LocalDensity.current
    val hourPixels = with(density) { hourHeight.toPx() }
    val dayPixels = with(density) { width.toPx() }
    val handle = with(density) { 48.dp.toPx() }
    val current by rememberUpdatedState(propose)
    var resize by remember(item) { mutableStateOf(false) }
    var dragging by remember(item) { mutableStateOf(false) }
    var offset by remember(item) { mutableStateOf(Offset.Zero) }
    val minutes = AgendaShift.snap(offset.y, hourPixels)
    val days = if (week) (offset.x / dayPixels).roundToInt().coerceIn(-6, 6) else 0
    val gesture = if (!controllable) Modifier else Modifier.pointerInput(item, week, dayPixels, hourPixels) {
        detectDragGesturesAfterLongPress(
            onDragStart = {
                resize = size.height >= handle * 2 && it.y >= size.height - handle
                dragging = true
                offset = Offset.Zero
            },
            onDrag = { change, distance ->
                change.consume()
                offset += distance
            },
            onDragCancel = { dragging = false },
            onDragEnd = {
                dragging = false
                val elapsed = AgendaShift.snap(offset.y, hourPixels)
                val shift = if (week) (offset.x / dayPixels).roundToInt().coerceIn(-6, 6) else 0
                if (elapsed != 0 || shift != 0) current(item, shift, elapsed, resize)
            }
        )
    }
    val colors = MaterialTheme.colorScheme
    val accent = if (item.lane % 2 == 0) colors.primaryContainer else colors.secondaryContainer
    val ink = if (dragging) colors.onPrimary else if (item.lane % 2 == 0) colors.onPrimaryContainer else colors.onSecondaryContainer
    Box(modifier.padding(1.dp).clip(RoundedCornerShape(8.dp)).background(if (dragging) colors.primary else accent)
        .then(gesture).clickable(role = Role.Button) { open(item) }.semantics { contentDescription = item.description() }) {
        Column(Modifier.padding(6.dp)) {
            if (dragging) {
                Text(if (resize) "Dauer" else "Verschieben", color = ink, style = MaterialTheme.typography.labelMedium)
                val shifted = if (days == 0) "" else "$days T · "
                Text("$shifted$minutes Min.", color = ink, style = MaterialTheme.typography.labelMedium)
            } else {
                Text(item.title(), color = ink, style = MaterialTheme.typography.labelLarge,
                    maxLines = if (item.height < 50) 1 else 2, overflow = TextOverflow.Ellipsis)
                Text(item.clockRange(), color = ink, style = MaterialTheme.typography.labelSmall, maxLines = 2,
                    overflow = TextOverflow.Ellipsis)
            }
        }
        if (controllable && item.height >= 57) {
            Box(Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp)
                .size(32.dp, 4.dp).clip(RoundedCornerShape(2.dp)).background(ink))
        }
    }
}
