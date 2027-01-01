package org.schwier.leoposta

import java.time.DateTimeException
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.time.zone.ZoneOffsetTransition
import java.util.Locale

internal val DavDocument.hasSeriesDates: Boolean
    get() = kind == DavKind.Event && (!writable ||
        listOf("RDATE", "EXDATE", "EXRULE").any { property(it).isNotEmpty() })

// A fixed UNTIL can lose its final occurrence when the clock changes.
internal fun DavDocument.canShiftSeriesClock(): Boolean {
    if (!hasSeriesDates) return false
    return try {
        val rule = properties("RRULE").singleOrNull() ?: return false
        val start = AgendaStamp.read(properties("DTSTART").singleOrNull() ?: return false).checked()
        if (property("DTEND").isNotEmpty()) {
            val finish = properties("DTEND").singleOrNull() ?: return false
            length(start, AgendaStamp.read(finish).checked())
        }
        property("EXRULE").isEmpty() && property("RDATE").isEmpty() &&
            "UNTIL" !in checkedRule(rule.substringAfter(':').uppercase()) &&
            canEditOccurrence()
    } catch (_: DateTimeException) {
        false
    } catch (_: IllegalArgumentException) {
        false
    }
}

private val compactClock = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss", Locale.ROOT)

private fun AgendaStamp.checked(): AgendaStamp {
    require(!allDay && (zone == null || value.unambiguous(zone)))
    return this
}

private fun AgendaStamp.encode(time: LocalDateTime): String {
    require(time.year in 1..9999 && (zone == null || time.unambiguous(zone)))
    return time.format(compactClock) + if (utc) "Z" else ""
}

private fun length(start: AgendaStamp, end: AgendaStamp?): Duration? {
    if (end == null) return null
    require(start.matches(end) && end.value > start.value)
    return Duration.between(start.value, end.value)
}

// Operate on VEVENT properties only. A nested alarm may have its own UID
// and timestamps that are independent of the recurrence identity.
private class SeriesPart(private val lines: MutableList<String>, range: IntRange) {
    private val fields = mutableMapOf<String, MutableList<Int>>()

    init {
        var depth = 0
        for (i in range.first + 1 until range.last) {
            val line = lines[i]
            when {
                line.startsWith("BEGIN:", true) -> depth++
                line.startsWith("END:", true) -> { require(depth > 0); depth-- }
                depth == 0 -> fields.getOrPut(key(line)) { mutableListOf() }.add(i)
            }
        }
        require(depth == 0)
    }

    private fun index(name: String): Int? = fields[name]?.let { requireNotNull(it.singleOrNull()) }
    private fun value(name: String) = index(name)?.let { lines[it].substringAfter(':', "") }
    private fun stamp(name: String) = index(name)?.let { AgendaStamp.read(lines[it]).checked() }

    private fun replace(name: String, raw: String) {
        val i = requireNotNull(index(name))
        lines[i] = lines[i].substringBefore(':') + ":" + raw
    }

    fun move(clock: SeriesClock, primary: Boolean) {
        require(value("UID") == clock.uid)
        require("RDATE" !in fields && "EXRULE" !in fields)
        if (primary) {
            require("RECURRENCE-ID" !in fields)
            for (i in fields["EXDATE"].orEmpty()) {
                val prefix = lines[i].substringBefore(':') + ":"
                val dates = lines[i].substringAfter(':', "").split(',')
                lines[i] = prefix + dates.joinToString(",") { raw ->
                    val old = AgendaStamp.read(prefix + raw).checked()
                    old.encode(clock.shift(old))
                }
            }
            return
        }
        require("RRULE" !in fields && "EXDATE" !in fields)
        val id = requireNotNull(stamp("RECURRENCE-ID"))
        val next = clock.shift(id)
        replace("RECURRENCE-ID", id.encode(next))
        val start = stamp("DTSTART")
        val end = stamp("DTEND")
        if (start == null) {
            require(value("STATUS").equals("CANCELLED", true) && end == null)
            return
        }
        require(id.matches(start) && (end == null || "DURATION" !in fields))
        val duration = length(start, end)
        if (start.value != id.value) return
        replace("DTSTART", start.encode(next))
        if (duration != null) {
            val chosen = if (duration == clock.previousLength) clock.nextLength ?: duration else duration
            replace("DTEND", start.encode(next.plus(chosen)))
        }
    }
}

private fun AgendaStamp.checkRepeats(origin: LocalDate, days: List<LocalDate>?) {
    val region = zone ?: return
    val rules = region.rules
    if (rules.isFixedOffset) return
    val time = value.toLocalTime()
    if (days != null) {
        val offset = value.toLocalDate().toEpochDay() - origin.toEpochDay()
        for (day in days) {
            val local = day.plusDays(offset).atTime(time)
            require(local.year in 1..9999 && local.unambiguous(region))
        }
        return
    }

    // Long or unbounded rule. Reject clocks that can fall into a future
    // gap or overlap without enumerating the entire calendar.
    fun affected(change: ZoneOffsetTransition): Boolean {
        val first = minOf(change.dateTimeBefore, change.dateTimeAfter)
        val last = maxOf(change.dateTimeBefore, change.dateTimeAfter)
        val candidate = first.toLocalDate().atTime(time)
        return (if (candidate < first) candidate.plusDays(1) else candidate) < last
    }
    val earliest = value.atZone(region).toInstant()
    require(rules.transitions.none { it.instant >= earliest && affected(it) })
    require(rules.transitionRules.none { affected(it.createTransition(2000)) })
}

private class SeriesClock(previous: DavDocument, revised: DavDocument, regularDays: () -> List<LocalDate>?) {
    // Compare the same wire representation as SeriesPart, including TEXT escapes.
    val uid = previous.properties("UID").single().substringAfter(':', "").also { require(it.isNotBlank()) }
    private val from = AgendaStamp.read(previous.properties("DTSTART").single()).checked()
    private val to = AgendaStamp.read(revised.properties("DTSTART").single()).checked()
    private val oldEnd = end(previous)
    private val newEnd = end(revised)
    val previousLength = length(from, oldEnd)
    val nextLength = length(to, newEnd)

    init {
        require(from.matches(to) && from.value.toLocalDate() == to.value.toLocalDate())
        require((oldEnd == null) == (newEnd == null))
        if (to.zone?.rules?.isFixedOffset == false) {
            val days = regularDays()
            to.checkRepeats(to.value.toLocalDate(), days)
            newEnd?.checkRepeats(to.value.toLocalDate(), days)
        }
    }

    private fun end(doc: DavDocument): AgendaStamp? {
        if (doc.property("DTEND").isEmpty()) return null
        return AgendaStamp.read(doc.properties("DTEND").single()).checked()
    }

    fun shift(id: AgendaStamp): LocalDateTime {
        require(from.matches(id) && from.value.toLocalTime() == id.value.toLocalTime())
        return id.value.toLocalDate().atTime(to.value.toLocalTime())
    }
}

internal fun DavDocument.reconcileSeriesDates(updated: String, regularDays: () -> List<LocalDate>?): String {
    val revised = DavDocument(updated, DavKind.Event)
    fun same(name: String) = properties(name).toList() == revised.properties(name).toList()
    require(same("RRULE"))
    val sameStart = same("DTSTART")
    if (sameStart && same("DTEND")) return updated
    require(canShiftSeriesClock())
    try {
        val clock = SeriesClock(this, revised, regularDays)
        if (sameStart) return updated
        val out = revised.lines.toMutableList()
        for (part in revised.components) SeriesPart(out, part).move(clock, part == revised.master)
        return fileWire(out)
    } catch (e: DateTimeException) {
        throw IllegalArgumentException(e)
    }
}
