package org.schwier.leoposta

import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.time.temporal.Temporal

internal fun unfoldDav(raw: String): List<String> = raw.replace("\r\n", "\n")
    .replace(Regex("\n[ \t]"), "").trimEnd('\n').lines()

internal fun davRanges(lines: List<String>, type: String): List<IntRange> {
    val result = mutableListOf<IntRange>()
    var open = -1
    for ((i, line) in lines.withIndex()) {
        if (line.equals("BEGIN:$type", true)) {
            require(open < 0)
            open = i
        } else if (line.equals("END:$type", true)) {
            require(open >= 0)
            result.add(open..i)
            open = -1
        }
    }
    require(open < 0)
    return result
}

private val compactDate = DateTimeFormatter.BASIC_ISO_DATE
private val weekdayCodes = listOf("MO", "TU", "WE", "TH", "FR", "SA", "SU")
private val ruleTime = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss")
    .withResolverStyle(java.time.format.ResolverStyle.STRICT)
private val stamp = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss'Z'")

internal class DavDay @JvmOverloads constructor(
    val date: LocalDate,
    val original: LocalDate,
    val document: DavDocument,
    val addition: AgendaStamp? = null
)

private fun AgendaStamp.identity(day: LocalDate = value.toLocalDate()): Temporal {
    if (allDay) return day
    val local = day.atTime(value.toLocalTime())
    return if (zone == null) local else instantOn(day)
}

private fun AgendaStamp.instantOn(day: LocalDate = value.toLocalDate()): Instant {
    val wall = day.atTime(value.toLocalTime())
    val sourceZone = requireNotNull(zone)
    val offset = requireNotNull(sourceZone.rules.getValidOffsets(wall).singleOrNull())
    return wall.toInstant(offset)
}

// An imported series can carry a private VTIMEZONE. Keep its original
// local interval for metadata edits only. Never assign a guessed offset.
private fun DavDocument.unchangedCustomInterval(previous: DavDocument): Pair<AgendaStamp, AgendaStamp> {
    require(previous.hasSeriesDates)
    for (name in listOf("DTSTART", "DTEND", "RRULE"))
        require(properties(name).toList() == previous.properties(name).toList())
    val tzid = Regex("(?i);TZID=([^;:]+)")
    fun local(name: String): Pair<String, AgendaStamp> {
        val line = requireNotNull(properties(name).singleOrNull())
        val parameter = requireNotNull(tzid.findAll(line.substringBefore(':')).singleOrNull())
        val stamp = AgendaStamp.read(line.removeRange(parameter.range))
        require(!stamp.allDay && !stamp.utc && stamp.zone == null)
        return parameter.groupValues[1] to stamp
    }
    val (zone, start) = local("DTSTART")
    val (other, end) = local("DTEND")
    require(zone == other)
    return start to end
}

internal fun DavDocument.requireEventInterval(previous: DavDocument) {
    try {
        val (start, end) = try {
            AgendaStamp.read(properties("DTSTART").single()) to AgendaStamp.read(properties("DTEND").single())
        } catch (_: java.time.zone.ZoneRulesException) {
            unchangedCustomInterval(previous)
        }
        require(start.allDay == end.allDay)
        if (start.zone == null || end.zone == null) {
            require(!start.utc && !end.utc && end.value > start.value)
        } else {
            require(end.instantOn() > start.instantOn())
        }
    } catch (error: java.time.DateTimeException) {
        throw IllegalArgumentException(error)
    }
}

private fun DavDocument.recurrenceTimes(name: String, invalid: (() -> Unit)? = null) = properties(name).flatMap { line ->
    val prefix = line.substringBefore(':') + ":"
    line.substringAfter(':').splitToSequence(',').mapNotNull { raw ->
        try {
            AgendaStamp.read(prefix + raw)
        } catch (error: java.time.DateTimeException) {
            if (invalid == null) throw error
            invalid()
            null
        } catch (error: IllegalArgumentException) {
            if (invalid == null) throw error
            invalid()
            null
        }
    }
}

private fun rawDay(value: String) = runCatching { LocalDate.parse(value.take(8), compactDate) }.getOrNull()
private fun DavDocument.day(name: String) = runCatching { LocalDate.parse(field(name).take(10)) }.getOrNull()
internal class DavLength(val days: Long, val clock: Duration)

internal fun DavDocument.eventLength(allDay: Boolean): DavLength? {
    val line = properties("DURATION").firstOrNull() ?: return null
    require(properties("DTEND").none() && properties("DURATION").count() == 1)
    val raw = line.substringAfter(':').removePrefix("+")
    require(raw.matches(Regex("P([0-9]{1,7}W|([0-9]{1,7}D)?(T([0-9]{1,8}H)?([0-9]{1,8}M)?([0-9]{1,8}S)?)?)")))
    require(!raw.endsWith('T') && (!allDay || 'T' !in raw))
    val daily = raw.substringBefore('T')
    val count = when {
        daily == "P" -> 0L
        daily.endsWith("W") -> daily.drop(1).dropLast(1).toLong() * 7
        else -> daily.drop(1).dropLast(1).toLong()
    }
    val clock = if ('T' in raw) Duration.parse("PT" + raw.substringAfter('T')) else Duration.ZERO
    require(count > 0 || clock > Duration.ZERO)
    return DavLength(count, clock)
}

private fun DavDocument.spanDays(onLimit: () -> Unit): Long {
    if (kind == DavKind.Event && properties("DURATION").any()) {
        val allDay = field("DTSTART").length == 10
        val length = requireNotNull(eventLength(allDay))
        val span = length.days + length.clock.toDays() + if (allDay) 0 else 2
        if (span > 3660) onLimit()
        return span.coerceIn(1, 3660)
    }
    val start = day("DTSTART") ?: return 1
    val finish = day("DTEND") ?: return 1
    val exclusive = field("DTEND").length == 10 || field("DTEND").endsWith(" 00:00:00")
    return (ChronoUnit.DAYS.between(start, finish) + if (exclusive) 0 else 1).coerceIn(1, 3660)
}

private fun List<String>.top(name: String): String = firstOrNull { key(it) == name }.orEmpty()
private fun List<String>.value(name: String) = top(name).substringAfter(':', "")
private fun List<String>.wire() = filter(String::isNotBlank).joinToString("\r\n", postfix = "\r\n") { fold(it) }

internal class DavSeries(private val doc: DavDocument) {
    private val source = doc.lines
    private val ranges = doc.components
    private val primary = doc.master
    private val base = source.slice(primary)
    private val exceptions = ranges.filter { it != primary }.associateBy { rawDay(source.slice(it).value("RECURRENCE-ID")) }
    private val anchor = if (doc.kind == DavKind.Task) "DUE" else "DTSTART"
    private val first = doc.day(anchor)
    private val rule = doc.field("RRULE").uppercase().split(';').filter { it.isNotBlank() }
        .associate { it.substringBefore('=') to it.substringAfter('=') }
    private val unit = when (rule["FREQ"]) {
        "DAILY" -> ChronoUnit.DAYS
        "WEEKLY" -> ChronoUnit.WEEKS
        "MONTHLY" -> ChronoUnit.MONTHS
        "YEARLY" -> ChronoUnit.YEARS
        else -> null
    }
    private val weekdays = rule["BYDAY"]?.split(',')?.map { weekdayCodes.indexOf(it) }?.distinct()?.sorted()
    private val supported = unit != null && rule.keys.all { it in setOf("FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY") } &&
        (weekdays == null || unit == ChronoUnit.WEEKS && weekdays.all { it >= 0 }) &&
        listOf("COUNT", "INTERVAL").all { it !in rule || rule[it]?.toLongOrNull() in 1L..1000000L }
    private val skipped = doc.values("EXDATE").flatMap { it.split(',') }.mapNotNull(::rawDay).toSet()
    private fun sameClock(): Boolean = try {
        val template = AgendaStamp.read(base.top(anchor))
        val overrides = exceptions.values.asSequence().map { span ->
            val line = requireNotNull(source.slice(span).singleOrNull { key(it) == "RECURRENCE-ID" })
            AgendaStamp.read(line)
        }
        (doc.recurrenceTimes("EXDATE") + overrides).all {
            template.matches(it) && template.value.toLocalTime() == it.value.toLocalTime()
        }
    } catch (_: java.time.DateTimeException) {
        false
    } catch (_: IllegalArgumentException) {
        false
    }
    private val seriesId = base.value("UID")
    val editable by lazy {
        doc.kind == DavKind.Event && first != null && supported && seriesId.isNotBlank() &&
            "RECURRENCE-ID" !in base.map(::key) && ranges.size <= 256 && exceptions.size + 1 == ranges.size &&
            null !in exceptions.keys && ranges.all { source.slice(it).value("UID") == seriesId } &&
            source.none { it.startsWith("BEGIN:VTODO", true) || it.contains("RANGE=THISANDFUTURE", true) } &&
            (base.value("DTSTART").length > 8 || "VALUE=DATE" in base.top("DTSTART").uppercase()) &&
            "RDATE" !in base.map(::key) && sameClock()
    }

    private fun lastDay(until: String): LocalDate? {
        val date = rawDay(until) ?: return null
        val start = base.value(anchor)
        if ('T' !in until || 'T' !in start) return date
        return runCatching {
            val limit = LocalDateTime.parse(until.removeSuffix("Z"), ruleTime)
            val time = LocalDateTime.parse(start.removeSuffix("Z"), ruleTime).toLocalTime()
            val zone = base.top(anchor).substringBefore(':').split(';')
                .firstOrNull { it.startsWith("TZID=", true) }?.substringAfter('=')?.trim('"')
            if (until.endsWith('Z') && zone != null) {
                val instant = limit.toInstant(ZoneOffset.UTC)
                val region = ZoneId.of(zone)
                val day = instant.atZone(region).toLocalDate()
                if (day.atTime(time).atZone(region).toInstant() > instant) day.minusDays(1) else day
            } else if (time > limit.toLocalTime()) date.minusDays(1) else date
        }.getOrDefault(date)
    }

    private fun generated(from: LocalDate, until: LocalDate, checkActive: () -> Unit = {}, onLimit: () -> Unit = {}): List<LocalDate> {
        val origin = first ?: return emptyList()
        if (!supported || unit == null) return listOf(origin).filter { it >= from && it < until }
        val interval = rule["INTERVAL"]?.toLongOrNull() ?: 1L
        val count = rule["COUNT"]?.toLongOrNull() ?: Long.MAX_VALUE
        val cutoff = rule["UNTIL"]?.let(::lastDay)
        val offsets = weekdays ?: listOf(origin.dayOfWeek.value - 1)
        val anchorDay = if (weekdays != null) origin.minusDays(origin.dayOfWeek.value - 1L) else origin
        var n = if (count != Long.MAX_VALUE && unit in setOf(ChronoUnit.MONTHS, ChronoUnit.YEARS)) 0
            else maxOf(0L, unit.between(anchorDay, from) / interval - 1)
        var accepted = n * offsets.size - if (n > 0) offsets.count { it < origin.dayOfWeek.value - 1 } else 0
        val result = mutableListOf<LocalDate>()
        var attempts = 0
        while (accepted < count && result.size < 400) {
            if (attempts++ >= 25000) {
                onLimit()
                break
            }
            checkActive()
            val candidate = runCatching { anchorDay.plus(n * interval, unit) }.getOrNull() ?: break
            if (candidate >= until || cutoff != null && candidate > cutoff) break
            if (unit !in setOf(ChronoUnit.MONTHS, ChronoUnit.YEARS) || candidate.dayOfMonth == origin.dayOfMonth) {
                for (offset in offsets) {
                    checkActive()
                    val current = if (weekdays == null) candidate else candidate.plusDays(offset.toLong())
                    if (current < origin) continue
                    if (current >= until || accepted >= count || cutoff != null && current > cutoff) break
                    if (current >= from) result.add(current)
                    accepted++
                }
            }
            n++
        }
        return result
    }

    private fun isolated(component: List<String>): DavDocument =
        DavDocument((listOf("BEGIN:VCALENDAR", "VERSION:2.0") + component + "END:VCALENDAR").wire(), doc.kind)

    private fun instanceEnd(original: LocalDate): String? {
        val start = AgendaStamp.read(requireNotNull(base.singleOrNull { key(it) == "DTSTART" }))
        val instanceStart = start.zone?.let { start.instantOn(original) }
        if (base.none { key(it) == "DTEND" }) return null
        val end = AgendaStamp.read(requireNotNull(base.singleOrNull { key(it) == "DTEND" }))
        require(start.allDay == end.allDay)
        if (start.zone == null) {
            require(end.zone == null)
            return null
        }
        val destination = requireNotNull(end.zone)
        val duration = Duration.between(start.instantOn(), end.instantOn())
        require(duration > Duration.ZERO)
        val finish = requireNotNull(instanceStart).plus(duration).atZone(destination).toLocalDateTime()
        require(finish.year in 1..9999 && finish.unambiguous(destination))
        return finish.format(ruleTime) + if (end.utc) "Z" else ""
    }

    private fun template(original: LocalDate): List<String> {
        val start = requireNotNull(first)
        val offset = ChronoUnit.DAYS.between(start, original)
        val end = instanceEnd(original)
        return base.filterNot { key(it) in listOf("RRULE", "EXDATE", "RDATE", "EXRULE") }.map { line ->
            if (key(line) == "DTEND" && end != null) line.substringBefore(':') + ":" + end
            else if (key(line) !in setOf("DTSTART", "DTEND")) line else {
                val value = line.substringAfter(':')
                val day = requireNotNull(rawDay(value)).plusDays(offset)
                line.substringBefore(':') + ":" + day.format(compactDate) + value.drop(8)
            }
        }
    }

    private fun isolatedInstance(day: LocalDate): DavDocument {
        val lines = exceptions[day]?.let { source.slice(it) } ?: template(day)
        return isolated(lines.filterNot { key(it) == "RECURRENCE-ID" })
    }

    fun days(start: LocalDate, until: LocalDate): List<DavDay> = days(start, until) {}

    fun days(start: LocalDate, until: LocalDate, onLimit: () -> Unit = {}, checkActive: () -> Unit): List<DavDay> {
        val from = start.minusDays(doc.spanDays(onLimit) - 1)
        val dates = generated(from, until, checkActive, onLimit)
        if (doc.field("STATUS") == "CANCELLED") return emptyList()
        if (ranges.size == 1 && doc.properties("EXDATE").none() && doc.properties("RDATE").none()) {
            return dates.map {
                checkActive()
                DavDay(it, it, doc)
            }
        }
        val template = AgendaStamp.read(base.top(anchor))
        val blocked = mutableSetOf<Temporal>()
        val result = mutableListOf<DavDay>()
        for (excluded in doc.recurrenceTimes("EXDATE")) {
            checkActive()
            blocked.add(excluded.identity())
        }
        val overrides = mutableSetOf<Temporal>()
        for (span in ranges) {
            if (span == primary) continue
            checkActive()
            val component = source.slice(span)
            val original = AgendaStamp.read(requireNotNull(component.singleOrNull { key(it) == "RECURRENCE-ID" }))
            require(component.value("UID") == seriesId)
            val identity = original.identity()
            blocked.add(identity)
            if (!overrides.add(identity) || component.value("STATUS").equals("CANCELLED", true)) continue
            val item = isolated(component)
            val current = item.day(anchor) ?: continue
            if (current < until && current.plusDays(item.spanDays(onLimit)) > start) {
                result.add(DavDay(current, original.value.toLocalDate(), item))
            }
        }
        fun available(time: AgendaStamp, day: LocalDate): Boolean {
            if (time.zone != null && !day.atTime(time.value.toLocalTime()).unambiguous(time.zone)) {
                onLimit()
                return false
            }
            return blocked.add(time.identity(day))
        }
        for (date in dates) {
            checkActive()
            if (available(template, date)) result.add(DavDay(date, date, doc))
        }
        for (addition in doc.recurrenceTimes("RDATE", onLimit)) {
            checkActive()
            if (result.size >= 400) {
                onLimit()
                break
            }
            if (!addition.matches(template) && (addition.zone == null || template.zone == null)) {
                onLimit()
                continue
            }
            val date = addition.value.toLocalDate()
            if (date in from..<until && available(addition, date)) {
                result.add(DavDay(date, date, doc, addition))
            }
        }
        return result.sortedBy { it.date }
    }

    fun instance(original: LocalDate): DavDocument {
        require(editable && original !in skipped && generated(original, original.plusDays(1)).contains(original))
        return isolatedInstance(original)
    }

    private fun replace(part: IntRange, replacement: List<String>) =
        (source.take(part.first) + replacement + source.drop(part.last + 1)).wire()

    private fun clockDates(): List<LocalDate>? {
        val count = rule["COUNT"]?.toIntOrNull() ?: return null
        if (count > 400) return null
        val dates = generated(requireNotNull(first), LocalDate.of(10000, 1, 1))
        require(dates.size == count)
        return dates
    }

    fun renderMaster(changes: Map<String, String>): String {
        require(doc.kind == DavKind.Event && (editable || doc.writable))
        val master = if (doc.writable) doc else isolated(base)
        val updated = master.render(changes, ContactPhotoEdit.Keep)
        if (doc.writable) return doc.reconcileSeriesDates(updated, ::clockDates)
        val lines = unfoldDav(updated)
        val combined = replace(primary, lines.slice(davRanges(lines, "VEVENT").single()))
        return doc.reconcileSeriesDates(combined, ::clockDates)
    }

    fun change(original: LocalDate, changes: Map<String, String>?): String {
        val occurrence = instance(original)
        val date = base.top("DTSTART").substring("DTSTART".length)
        val datePart = date.substringBefore(':') + ":" + original.format(compactDate) + date.substringAfter(':').drop(8)
        val old = exceptions[original]
        if (changes == null) {
            val kept = source.filterIndexed { index, _ -> old == null || index !in old }.toMutableList()
            val master = davRanges(kept, "VEVENT").single { kept.slice(it).value("RECURRENCE-ID").isEmpty() }
            kept.add(master.last, "EXDATE$datePart")
            return kept.wire()
        }
        require(changes["RRULE"].isNullOrEmpty())
        val changed = unfoldDav(occurrence.render(changes))
        val event = changed.slice(davRanges(changed, "VEVENT").single()).toMutableList()
        event.add(1, "RECURRENCE-ID$datePart")
        val stampIndex = event.indexOfFirst { key(it) == "DTSTAMP" }
        if (stampIndex >= 0) event[stampIndex] = "DTSTAMP:" + LocalDateTime.now(ZoneOffset.UTC).format(stamp)
        return if (old != null) replace(old, event) else {
            val index = source.indexOfLast { it.equals("END:VCALENDAR", true) }
            require(index > 0)
            (source.take(index) + event + source.drop(index)).wire()
        }
    }
}
internal fun checkedRule(raw: String): String {
    val items = raw.split(';')
    val parsed = items.associate { it.substringBefore('=') to it.substringAfter('=', "") }
    require(parsed.size == items.size)
    require(parsed.keys.all { it in setOf("FREQ", "INTERVAL", "COUNT", "BYDAY", "UNTIL") })
    require(parsed["FREQ"] in setOf("DAILY", "WEEKLY", "MONTHLY", "YEARLY"))
    require("COUNT" !in parsed || "UNTIL" !in parsed)
    for (name in listOf("COUNT", "INTERVAL")) {
        parsed[name]?.let { require(it.all(Char::isDigit) && it.toLongOrNull() in 1L..1000000L) }
    }
    parsed["BYDAY"]?.let {
        val codes = it.split(',')
        require(parsed["FREQ"] == "WEEKLY" && codes.distinct() == codes && codes.all { day -> day in weekdayCodes })
    }
    parsed["UNTIL"]?.let {
        if (it.length == 8) LocalDate.parse(it, compactDate)
        else LocalDateTime.parse(it.removeSuffix("Z"), ruleTime)
    }
    return raw
}
