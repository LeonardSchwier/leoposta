package org.schwier.leoposta

import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.ResolverStyle
import java.time.temporal.TemporalAdjusters
import java.util.Locale

private val wallFormat = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss", Locale.ROOT).withResolverStyle(ResolverStyle.STRICT)
private val ordinal = Regex("""(-?[1-4])(MO|TU|WE|TH|FR|SA|SU)""")
private val weekdays = listOf("MO", "TU", "WE", "TH", "FR", "SA", "SU")
private val zoneOffset = Regex("""[+-][0-9]{4}(?:[0-9]{2})?""")

private fun offset(value: String?): ZoneOffset {
    require(value != null && value.matches(zoneOffset) && value != "-0000" && value != "-000000")
    return ZoneOffset.of(value)
}

private fun FileBlock.datesAt(year: Int, from: ZoneOffset): List<Instant> {
    val first = LocalDateTime.parse(requireNotNull(one("DTSTART")), wallFormat)
    val dates = mutableListOf(first.toInstant(from))
    require(fields("EXDATE").isEmpty() && fields("EXRULE").isEmpty())
    for (field in fields("RDATE")) {
        require(field.raw.startsWith("RDATE:", true) && field.value.length <= 2048)
        for (entry in field.value.split(',')) {
            require(dates.size < 512)
            dates.add(LocalDateTime.parse(entry, wallFormat).toInstant(from))
        }
    }
    val rule = one("RRULE") ?: return dates
    require(rule.length in 1..160)
    val pieces = rule.uppercase(Locale.ROOT).split(';')
    val parts = pieces.associate { it.substringBefore('=') to it.substringAfter('=', "") }
    require(parts.size == pieces.size && parts.keys.all { it in setOf("FREQ", "BYDAY", "BYMONTH", "UNTIL", "INTERVAL") })
    require(parts["FREQ"] == "YEARLY" && (parts["INTERVAL"] ?: "1") == "1")
    val month = parts.getValue("BYMONTH").toInt()
    val day = requireNotNull(ordinal.matchEntire(parts.getValue("BYDAY"))).groupValues
    val change = TemporalAdjusters.dayOfWeekInMonth(day[1].toInt(), java.time.DayOfWeek.of(weekdays.indexOf(day[2]) + 1))
    val limit = parts["UNTIL"]?.let {
        require(it.endsWith('Z'))
        LocalDateTime.parse(it.dropLast(1), wallFormat).toInstant(ZoneOffset.UTC)
    }
    val through = if (limit == null) year else minOf(year, limit.atOffset(from).year)
    for (y in maxOf(first.year, through - 1)..through) {
        val date = LocalDate.of(y, month, 1).with(change).atTime(first.toLocalTime())
        val instant = date.toInstant(from)
        if (date >= first && (limit == null || instant <= limit)) dates.add(instant)
    }
    return dates
}

internal fun checkInviteZone(calendar: FileBlock, field: FileProperty) {
    val name = field.zone ?: return
    val definitions = calendar.children.filter { it.type == "VTIMEZONE" && it.one("TZID") == name }
    if (definitions.isEmpty()) return
    val definition = definitions.single()
    val local = LocalDateTime.parse(field.value, wallFormat)
    val expected = ZoneId.of(name).rules.getValidOffsets(local).single()
    val whenUtc = local.toInstant(expected)
    require(definition.children.size in 1..32)
    val offsets = mutableMapOf<Instant, ZoneOffset>()
    for (period in definition.children) {
        val from = offset(period.one("TZOFFSETFROM"))
        val to = offset(period.one("TZOFFSETTO"))
        for (instant in period.datesAt(local.year + 1, from)) {
            require(offsets.put(instant, to)?.let { it == to } != false)
        }
    }
    val effective = offsets.keys.filter { it <= whenUtc }.maxOrNull()
    require(effective != null && offsets[effective] == expected)
}
