package org.schwier.leoposta

import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

internal val DavDocument.eventSeries: Boolean
    get() = kind == DavKind.Event && (components.size > 1 ||
        listOf("RRULE", "RDATE", "EXRULE", "EXDATE", "RECURRENCE-ID").any { property(it).isNotEmpty() })

internal class DavMatch(val row: DavResource, val occurrence: DavDay? = null, val item: AgendaItem? = null) {
    val displayDate: LocalDate? get() = item?.start?.toLocalDate() ?: occurrence?.date
}
internal class DavResults(val rows: List<DavMatch> = emptyList(), val incomplete: Boolean = false)

private val exactTime = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss", Locale.ROOT)

internal fun AgendaItem.moment(name: String): String {
    val first = name == "DTSTART"
    val moment = if (first) start else end
    val offset = if (first) startOffset else endOffset
    return if (allDay) moment.toLocalDate().toString() else moment.format(exactTime) + (offset?.let { " " + it.id } ?: "")
}

internal fun agendaMatches(
    rows: List<DavResource>, days: List<LocalDate>, zone: ZoneId, query: String, checkActive: () -> Unit
): DavResults {
    val view = AgendaProjection.build(rows, days, zone, checkActive)
    val entries = view.days.values.asSequence().flatten().distinctBy { it.occurrence }.filter { item ->
        checkActive()
        val document = item.occurrence.document
        query.isEmpty() || DavKind.Event.fields.keys.any { key ->
            if (key == "DTSTART" || key == "DTEND") {
                document.position(key) != null && item.moment(key).contains(query, true)
            } else document.values(key).any { it.contains(query, true) }
        }
    }.map { DavMatch(it.row, it.occurrence, it) }.toList()
    return DavResults(entries, view.incomplete)
}
