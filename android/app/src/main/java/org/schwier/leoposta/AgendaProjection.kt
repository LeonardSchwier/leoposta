package org.schwier.leoposta

import java.time.DateTimeException
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.temporal.ChronoUnit
import java.util.PriorityQueue

internal class AgendaItem(
    val row: DavResource,
    val occurrence: DavDay,
    val date: LocalDate,
    val start: LocalDateTime,
    val end: LocalDateTime,
    val allDay: Boolean,
    val top: Int,
    val height: Int,
    val lane: Int,
    val lanes: Int,
    internal val viewZone: ZoneId? = null,
    val startOffset: ZoneOffset? = null,
    val endOffset: ZoneOffset? = null
)

internal class AgendaProjection(val days: Map<LocalDate, List<AgendaItem>>, val incomplete: Boolean) {
    companion object {
        fun build(
            rows: List<DavResource>,
            days: List<LocalDate>,
            zone: ZoneId,
            checkActive: () -> Unit = {}
        ): AgendaProjection {
            if (days.isEmpty()) return AgendaProjection(emptyMap(), false)
            if (days.size > 366 || days.zipWithNext().any { (a, b) -> b.toEpochDay() - a.toEpochDay() != 1L } ||
                days.first().year < 1 || days.last().year > 10000) return AgendaProjection(emptyMap(), true)
            return AgendaWindow(days.first(), days.last().plusDays(1), zone, checkActive).project(rows)
        }
    }
}

private class CandidateLimit : RuntimeException()

private const val maxRows = 5000
private const val maxEntries = 4096

private class Segment(
    val row: DavResource,
    val occurrence: DavDay,
    val start: LocalDateTime,
    val end: LocalDateTime,
    val allDay: Boolean,
    val top: Int,
    val bottom: Int,
    val startOffset: ZoneOffset?,
    val endOffset: ZoneOffset?
) {
    var lane = 0
    val visualTop = minOf(top, 1440 - 30)
    val visualBottom = maxOf(bottom, visualTop + 30)

    fun item(date: LocalDate, width: Int, zone: ZoneId?) =
        AgendaItem(row, occurrence, date, start, end, allDay, top, bottom - top, lane, width, zone, startOffset, endOffset)
}

private val segmentOrder = compareBy<Segment>({ !it.allDay }, { it.top }, { -it.bottom }, { it.row.href }, { it.occurrence.original })

private class AgendaWindow(
    private val first: LocalDate,
    private val until: LocalDate,
    private val zone: ZoneId,
    private val checkActive: () -> Unit
) {
    private val buckets = sortedMapOf<LocalDate, MutableList<Segment>>()
    private var incomplete = false
    private var size = 0
    private var remaining = 100000

    private fun checkCandidate() {
        checkActive()
        if (remaining-- <= 0) throw CandidateLimit()
    }

    fun project(rows: List<DavResource>): AgendaProjection {
        if (rows.size > maxRows) incomplete = true
        for (row in rows.take(maxRows)) {
            checkActive()
            if (size >= maxEntries) {
                incomplete = true
                break
            }
            if (row.document.kind != DavKind.Event) continue
            try {
                expand(row)
            } catch (_: CandidateLimit) {
                incomplete = true
                break
            } catch (_: DateTimeException) {
                incomplete = true
            } catch (_: IllegalArgumentException) {
                incomplete = true
            }
        }
        val dates = buckets.mapValues { (date, entries) ->
            checkActive()
            layout(date, entries.sortedWith(segmentOrder))
        }
        return AgendaProjection(dates, incomplete)
    }

    private fun expand(row: DavResource) {
        val doc = row.document
        if (doc.field("STATUS").equals("CANCELLED", true)) return
        val origin = AgendaStamp.read(doc.property("DTSTART"))
        if (doc.properties("RRULE").any()) checkedRule(doc.field("RRULE").uppercase())
        if (doc.properties("EXRULE").any() || doc.properties("RRULE").count() > 1) incomplete = true
        val margin = if (origin.allDay) 0L else 2L
        val occurrences = doc.days(first.minusDays(margin), until.plusDays(margin), onLimit = { incomplete = true }, checkActive = ::checkCandidate)
        if (occurrences.size >= 400) incomplete = true
        for (occurrence in occurrences) {
            checkActive()
            if (size >= maxEntries) {
                incomplete = true
                break
            }
            try {
                projectOccurrence(row, occurrence, occurrence.addition)
            } catch (_: DateTimeException) {
                incomplete = true
            } catch (_: IllegalArgumentException) {
                incomplete = true
            }
        }
    }

    private fun projectOccurrence(row: DavResource, occurrence: DavDay, added: AgendaStamp?) {
        val doc = occurrence.document
        if (doc.field("STATUS").equals("CANCELLED", true)) return
        val master = AgendaStamp.read(doc.property("DTSTART"))
        val start = added ?: master
        val days = ChronoUnit.DAYS.between(start.value.toLocalDate(), occurrence.date)
        val startPoint = start.resolved(days, zone)
        val begin = startPoint?.toLocalDateTime() ?: start.value.plusDays(days)
        val allDay = start.allDay
        val finish = doc.properties("DTEND").firstOrNull()?.let { AgendaStamp.read(it) }
        require(finish == null || finish.allDay == allDay)
        val length = doc.eventLength(allDay)
        val repeated = days != 0L || added != null
        val endPoint = when {
            length != null && startPoint != null -> {
                val point = requireNotNull(start.resolved(days + length.days, zone))
                point.plus(length.clock)
            }
            allDay || finish == null -> null
            repeated && master.zone != null -> {
                val duration = Duration.between(requireNotNull(master.resolved(0, zone)), requireNotNull(finish.resolved(0, zone)))
                requireNotNull(startPoint).plus(duration)
            }
            added != null -> AgendaStamp(begin.plus(Duration.between(master.value, finish.value)), false, null, false).resolved(0, zone)
            else -> finish.resolved(days, zone)
        }
        val end = when {
            endPoint != null -> endPoint.toLocalDateTime()
            length != null -> begin.plusDays(length.days).plus(length.clock)
            finish == null -> if (allDay) begin.plusDays(1) else begin
            added != null -> begin.plus(Duration.between(master.value, finish.value))
            else -> finish.value.plusDays(days)
        }
        val elapsed = if (startPoint != null && endPoint != null) Duration.between(startPoint, endPoint) else null
        if (elapsed != null) require(elapsed > Duration.ZERO)
        val displayEnd = if (end <= begin && elapsed != null) begin.plus(elapsed) else end
        require(displayEnd > begin || displayEnd == begin && !allDay && finish == null)
        val offsets = !allDay && (!begin.unambiguous(zone) || !end.unambiguous(zone))
        var date = maxOf(first, begin.toLocalDate())
        while (date < until && (date.atStartOfDay() < displayEnd || date.atStartOfDay() == begin)) {
            if (size == maxEntries) {
                incomplete = true
                break
            }
            val top = if (date == begin.toLocalDate()) begin.toLocalTime().toSecondOfDay() / 60 else 0
            val bottom = if (date < displayEnd.toLocalDate()) 1440 else (displayEnd.toLocalTime().toSecondOfDay() + 59) / 60
            buckets.getOrPut(date) { mutableListOf() }.add(Segment(row, occurrence, begin, end, allDay, top, maxOf(top + 1, bottom),
                if (offsets) startPoint?.offset else null, if (offsets) endPoint?.offset else null))
            size++
            date = date.plusDays(1)
        }
    }

    private fun layout(date: LocalDate, sorted: List<Segment>): List<AgendaItem> {
        val output = mutableListOf<AgendaItem>()
        val visibleZone = zone.takeUnless { incomplete }
        val active = PriorityQueue(compareBy<Segment> { it.visualBottom })
        val free = PriorityQueue<Int>()
        var width = 0
        val group = mutableListOf<Segment>()
        fun emit() {
            for (entry in group) output.add(entry.item(date, width, visibleZone))
            group.clear()
            free.clear()
            width = 0
        }
        for (entry in sorted) {
            checkActive()
            if (entry.allDay) {
                output.add(entry.item(date, 1, visibleZone))
                continue
            }
            while (true) {
                val earliest = active.peek() ?: break
                if (earliest.visualBottom > entry.visualTop) break
                free.add(active.remove().lane)
            }
            if (active.isEmpty()) emit()
            entry.lane = free.poll() ?: width++
            active.add(entry)
            group.add(entry)
        }
        emit()
        return output
    }
}
