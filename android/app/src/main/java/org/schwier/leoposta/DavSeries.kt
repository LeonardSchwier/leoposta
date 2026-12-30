package org.schwier.leoposta

import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit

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

internal class DavDay(val date: LocalDate, val original: LocalDate, val document: DavDocument)

private fun rawDay(value: String) = runCatching { LocalDate.parse(value.take(8), compactDate) }.getOrNull()
private fun DavDocument.day(name: String) = runCatching { LocalDate.parse(field(name).take(10)) }.getOrNull()
private fun DavDocument.spanDays(): Long {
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
    private val extra = doc.values("RDATE").flatMap { it.split(',') }.mapNotNull(::rawDay)
    private val seriesId = base.value("UID")
    val editable = doc.kind == DavKind.Event && first != null && supported && seriesId.isNotBlank() &&
        "RECURRENCE-ID" !in base.map(::key) && ranges.size <= 256 && exceptions.size + 1 == ranges.size &&
        null !in exceptions.keys && ranges.all { source.slice(it).value("UID") == seriesId } &&
        source.none { it.startsWith("BEGIN:VTODO", true) || it.contains("RANGE=THISANDFUTURE", true) } &&
        (base.value("DTSTART").length > 8 || "VALUE=DATE" in base.top("DTSTART").uppercase()) &&
        "RDATE" !in base.map(::key)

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

    private fun generated(from: LocalDate, until: LocalDate): List<LocalDate> {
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
        while (accepted < count && result.size < 400 && attempts++ < 25000) {
            val candidate = runCatching { anchorDay.plus(n * interval, unit) }.getOrNull() ?: break
            if (candidate >= until || cutoff != null && candidate > cutoff) break
            if (unit !in setOf(ChronoUnit.MONTHS, ChronoUnit.YEARS) || candidate.dayOfMonth == origin.dayOfMonth) {
                for (offset in offsets) {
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

    private fun template(original: LocalDate): List<String> {
        val start = requireNotNull(first)
        val offset = ChronoUnit.DAYS.between(start, original)
        return base.filterNot { key(it) in listOf("RRULE", "EXDATE", "RDATE", "EXRULE") }.map { line ->
            if (key(line) !in setOf("DTSTART", "DTEND")) line else {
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

    fun days(start: LocalDate, until: LocalDate): List<DavDay> {
        val from = start.minusDays(doc.spanDays() - 1)
        val result = (generated(from, until) + extra).asSequence().distinct()
            .filter { it in from..<until && it !in skipped && it !in exceptions && doc.field("STATUS") != "CANCELLED" }
            .take(400).map { DavDay(it, it, doc) }.toMutableList()
        for ((original, span) in exceptions) {
            if (original == null) continue
            val item = isolated(source.slice(span))
            val current = item.day(anchor) ?: continue
            if (item.field("STATUS") != "CANCELLED" && current < until && current.plusDays(item.spanDays()) > start) {
                result.add(DavDay(current, original, item))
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

    fun renderMaster(changes: Map<String, String>): String {
        require(editable)
        require(changes["DTSTART"]?.let { it == doc.field("DTSTART") } != false)
        require(changes["RRULE"]?.let { it == doc.field("RRULE") } != false)
        val updated = isolated(base).render(changes)
        val lines = unfoldDav(updated)
        return replace(primary, lines.slice(davRanges(lines, "VEVENT").single()))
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
