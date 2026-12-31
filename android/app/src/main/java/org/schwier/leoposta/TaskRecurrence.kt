package org.schwier.leoposta

import java.time.DateTimeException
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.ResolverStyle
import java.time.temporal.ChronoUnit

internal data class TaskAdvance(val start: String, val due: String?, val remaining: Int?, val shiftSeconds: Long) {
    override fun toString() = "TaskAdvance(redacted)"
}

private val compactTime = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss").withResolverStyle(ResolverStyle.STRICT)
private val weekday = listOf("MO", "TU", "WE", "TH", "FR", "SA", "SU")
private val dateText = Regex("[0-9]{8}")
private val timestampText = Regex("[0-9]{8}T[0-9]{6}Z?")
private const val maxExclusions = 1000
private const val maxYears = 200

private class TimeBase(val dateOnly: Boolean, val utc: Boolean, val zone: ZoneId?) {
    fun matches(other: TimeBase) = dateOnly == other.dateOnly && utc == other.utc && zone == other.zone

    fun exists(time: LocalDateTime) = zone == null || zone.rules.getValidOffsets(time).isNotEmpty()

    fun parse(text: String): LocalDateTime {
        val time = if (dateOnly) {
            require(dateText.matches(text))
            LocalDate.parse(text, DateTimeFormatter.BASIC_ISO_DATE).atStartOfDay()
        } else {
            require(timestampText.matches(text) && utc == text.endsWith('Z'))
            LocalDateTime.parse(text.removeSuffix("Z"), compactTime)
        }
        require(time.year in 1..9999 && exists(time))
        return time
    }

    fun wire(time: LocalDateTime): String {
        require(time.year in 1..9999 && exists(time))
        if (dateOnly) return time.toLocalDate().format(DateTimeFormatter.BASIC_ISO_DATE)
        return time.format(compactTime) + if (utc) "Z" else ""
    }

    fun pastLimit(text: String): (LocalDateTime) -> Boolean {
        if (zone == null) {
            val limit = parse(text)
            return { it > limit }
        }
        val limit = TimeBase(false, true, null).parse(text).toInstant(ZoneOffset.UTC)
        return { it.atZone(zone).toInstant() > limit }
    }
}

private fun parameters(parts: List<String>): Map<String, String> {
    val result = mutableMapOf<String, String>()
    for (part in parts) {
        val name = part.substringBefore('=').uppercase()
        val value = part.substringAfter('=', "")
        require(name.isNotEmpty() && value.isNotEmpty() && result.put(name, value) == null)
    }
    return result
}

private fun timeBase(line: String): TimeBase {
    val params = parameters(line.substringBefore(':').split(';').drop(1))
    require(params.keys.all { it == "VALUE" || it == "TZID" || it.startsWith("X-") })
    val dateOnly = when (params["VALUE"]?.uppercase()) {
        "DATE" -> true
        "DATE-TIME" -> false
        null -> dateText.matches(line.substringAfter(':').substringBefore(','))
        else -> throw IllegalArgumentException()
    }
    val utc = line.substringAfter(':').substringBefore(',').endsWith('Z')
    val zone = params["TZID"]?.let {
        val id = it.removeSurrounding("\"")
        require(!dateOnly && !utc && id in ZoneId.getAvailableZoneIds())
        ZoneId.of(id)
    }
    return TimeBase(dateOnly, utc, zone)
}

private fun DavDocument.singleField(name: String): String? {
    val lines = properties(name).take(2).toList()
    require(lines.size <= 1)
    return lines.firstOrNull()
}

private fun DavDocument.excludedTimes(base: TimeBase): Set<LocalDateTime> {
    val skipped = mutableSetOf<LocalDateTime>()
    var count = 0
    for (line in properties("EXDATE")) {
        require(line.length <= 32768 && base.matches(timeBase(line)))
        for (text in line.substringAfter(':', "").splitToSequence(',')) {
            require(++count <= maxExclusions)
            skipped.add(base.parse(text))
        }
    }
    return skipped
}

private val weekDuration = Regex("""P([0-9]{1,6})W""")
private val dayDuration = Regex("""P(?:[0-9]{1,6}D)?(?:T(?:[0-9]{1,8}H)?(?:[0-9]{1,8}M)?(?:[0-9]{1,8}S)?)?""")

private fun durationSeconds(line: String, dateOnly: Boolean): Long {
    require(line.substringBefore(':').equals("DURATION", true))
    val text = line.substringAfter(':', "").removePrefix("+")
    val weeks = weekDuration.matchEntire(text)?.groupValues?.get(1)
    val duration = if (weeks != null) {
        Duration.ofDays(weeks.toLong() * 7)
    } else {
        require(dayDuration.matches(text) && (!dateOnly || 'T' !in text))
        require('H' !in text || 'S' !in text || 'M' in text)
        Duration.parse(text)
    }
    require(duration.seconds in 1..maxYears * 366 * 86400L)
    return duration.seconds
}

private class TaskRule(line: String, base: TimeBase, origin: LocalDateTime) {
    private val parts = parameters(line.substringAfter(':', "").uppercase().split(';'))
    private val frequency = parts["FREQ"]
    private val interval = parts["INTERVAL"]?.let { positive(it, 999) } ?: 1
    val count = parts["COUNT"]?.let { positive(it, 999999) }
    val pastLimit = parts["UNTIL"]?.let(base::pastLimit)
    private val days = parts["BYDAY"]?.split(',')?.map { weekday.indexOf(it) }

    init {
        require(line.substringBefore(':').equals("RRULE", true))
        require(parts.keys.all { it in setOf("FREQ", "INTERVAL", "COUNT", "UNTIL", "BYDAY") })
        require(frequency in listOf("DAILY", "WEEKLY", "MONTHLY", "YEARLY"))
        require(count == null || pastLimit == null)
        if (days != null) {
            require(frequency == "WEEKLY" && -1 !in days && days.distinct().size == days.size)
            require(origin.dayOfWeek.value - 1 in days)
        }
    }

    private fun positive(text: String, max: Int): Int {
        require(text.all { it in '0'..'9' })
        return requireNotNull(text.toIntOrNull()).also { require(it in 1..max) }
    }

    fun candidates(origin: LocalDateTime): Sequence<LocalDateTime> = sequence {
        val firstDay = origin.dayOfWeek.value - 1
        val weekly = days?.sorted() ?: listOf(firstDay)
        for (period in 0..4096) {
            val offset = period * interval.toLong()
            val first = when (frequency) {
                "DAILY" -> origin.plusDays(offset)
                "WEEKLY" -> origin.minusDays(firstDay.toLong()).plusWeeks(offset)
                "MONTHLY" -> origin.withDayOfMonth(1).plusMonths(offset)
                else -> origin.withDayOfMonth(1).plusYears(offset)
            }
            require(first.year <= origin.year + maxYears && first.year <= 9999)
            when (frequency) {
                "WEEKLY" -> for (day in weekly) {
                    val candidate = first.plusDays(day.toLong())
                    if (candidate > origin) yield(candidate)
                }
                "DAILY" -> if (period > 0) yield(first)
                else -> if (period > 0 && origin.dayOfMonth <= first.toLocalDate().lengthOfMonth()) {
                    yield(first.withDayOfMonth(origin.dayOfMonth))
                }
            }
        }
        throw IllegalArgumentException()
    }
}

private class TaskSchedule(
    val base: TimeBase, val origin: LocalDateTime, val due: LocalDateTime?, val duration: Long?
)

private fun schedule(doc: DavDocument): TaskSchedule {
    val startLine = doc.singleField("DTSTART")
    val dueLine = doc.singleField("DUE")
    val anchor = requireNotNull(startLine ?: dueLine)
    val base = timeBase(anchor)
    val origin = base.parse(anchor.substringAfter(':', ""))
    val due = dueLine?.let {
        require(base.matches(timeBase(it)))
        base.parse(it.substringAfter(':', "")).also { time -> require(time >= origin && (time != origin || startLine == null || doc.singleField("RRULE") != null)) }
    }
    val duration = doc.singleField("DURATION")?.let {
        require(startLine != null && due == null)
        durationSeconds(it, base.dateOnly)
    }
    return TaskSchedule(base, origin, due, duration)
}

internal fun validateTaskSchedule(doc: DavDocument) {
    if (doc.property("DTSTART").isNotEmpty() || doc.property("DUE").isNotEmpty()) schedule(doc)
    else require(doc.property("DURATION").isEmpty() && doc.property("RRULE").isEmpty())
}

internal fun shiftedTaskStart(original: DavDocument, newDue: String): String {
    val old = schedule(original)
    val previous = requireNotNull(old.due)
    require(old.base.matches(timeBase(newDue)))
    val due = old.base.parse(newDue.substringAfter(':', ""))
    val shift = ChronoUnit.SECONDS.between(previous, due)
    return old.base.wire(old.origin.plusSeconds(shift))
}

internal fun taskTriggerShift(original: DavDocument, advance: TaskAdvance): Long {
    val old = schedule(original)
    val zone = old.base.zone ?: return advance.shiftSeconds
    val next = old.base.parse(advance.start)
    return ChronoUnit.SECONDS.between(old.origin.atZone(zone).toInstant(), next.atZone(zone).toInstant())
}

private fun advanceSeries(doc: DavDocument): TaskAdvance? {
    require(doc.kind == DavKind.Task && doc.writable && doc.components.size == 1)
    require(!doc.singleField("UID")?.substringAfter(':', "").isNullOrBlank())
    require(listOf("RECURRENCE-ID", "RDATE", "EXRULE").none { doc.properties(it).any() })
    val schedule = schedule(doc)
    val base = schedule.base
    val origin = schedule.origin
    val due = schedule.due
    val duration = schedule.duration
    val line = requireNotNull(doc.singleField("RRULE"))
    require(line.length <= 1024)
    val rule = TaskRule(line, base, origin)
    val excluded = doc.excludedTimes(base)
    require(origin !in excluded)
    var remaining = rule.count
    if (remaining == 1) return null
    for (candidate in rule.candidates(origin)) {
        if (rule.pastLimit?.invoke(candidate) == true) return null
        if (!base.exists(candidate)) continue
        remaining = remaining?.minus(1)
        if (candidate in excluded) {
            if (remaining == 1) return null
            continue
        }
        val shift = ChronoUnit.SECONDS.between(origin, candidate)
        val nextDue = due?.let { base.wire(it.plusSeconds(shift)) }
        if (duration != null) require(candidate.plusSeconds(duration).year <= 9999)
        return TaskAdvance(base.wire(candidate), nextDue, remaining, shift)
    }
    throw IllegalArgumentException()
}

internal fun nextTaskDate(doc: DavDocument): TaskAdvance? = try {
    advanceSeries(doc)
} catch (_: DateTimeException) {
    throw IllegalArgumentException()
}
