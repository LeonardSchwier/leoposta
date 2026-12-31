package org.schwier.leoposta

import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.ResolverStyle
import java.util.Locale

private val dayFormat = DateTimeFormatter.ofPattern("uuuuMMdd", Locale.ROOT).withResolverStyle(ResolverStyle.STRICT)
private val clockFormat = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss", Locale.ROOT).withResolverStyle(ResolverStyle.STRICT)
private val shownDay = DateTimeFormatter.ofPattern("dd.MM.uuuu", Locale.GERMANY)
private val shownClock = DateTimeFormatter.ofPattern("dd.MM.uuuu HH:mm", Locale.GERMANY)

internal fun inviteStamp(instant: Instant) = clockFormat.format(instant.atOffset(ZoneOffset.UTC)) + "Z"

internal class InviteTime private constructor(
    private val date: LocalDateTime, val allDay: Boolean, private val utc: Boolean
) {
    companion object {
        fun read(field: FileProperty): InviteTime {
            val head = field.raw.substringBefore(':').split(';').drop(1)
            val properties = head.associate {
                it.substringBefore('=').uppercase(Locale.ROOT) to it.substringAfter('=').removeSurrounding("\"")
            }
            require(properties.size == head.size && properties.keys.all { it == "VALUE" || it == "TZID" })
            val value = field.value
            val utc = value.endsWith('Z')
            val zone = field.zone
            val type = properties["VALUE"]?.uppercase(Locale.ROOT)
            if (value.length == 8) {
                require(zone == null && (type == null || type == "DATE"))
                val day = LocalDate.parse(value, dayFormat)
                require(day.year in 1..9999)
                return InviteTime(day.atStartOfDay(), true, false)
            }
            require((type == null || type == "DATE-TIME") && value.removeSuffix("Z").length == 15)
            val date = LocalDateTime.parse(value.removeSuffix("Z"), clockFormat)
            require(date.year in 1..9999)
            if (zone == null) return InviteTime(date, false, utc)
            require(!utc && zone in ZoneId.getAvailableZoneIds())
            val offset = requireNotNull(ZoneId.of(zone).rules.getValidOffsets(date).singleOrNull())
            val converted = date.atOffset(offset).withOffsetSameInstant(ZoneOffset.UTC).toLocalDateTime()
            require(converted.year in 1..9999)
            return InviteTime(converted, false, true)
        }

        fun fromWire(value: String) = read(FileProperty("DTSTART:" + value))
    }

    val wire: String get() = if (allDay) dayFormat.format(date) else clockFormat.format(date) + if (utc) "Z" else ""

    fun after(start: InviteTime) = allDay == start.allDay && utc == start.utc && date > start.date

    fun line(name: String) = name + (if (allDay) ";VALUE=DATE:" else ":") + wire

    fun display(end: InviteTime?, zone: ZoneId): String {
        if (allDay) {
            val last = end?.date?.minusDays(1)
            return "Ganztägig · " + date.format(shownDay) +
                if (last == null || last == date) "" else " – " + last.format(shownDay)
        }
        fun time(value: LocalDateTime): String {
            if (!utc) return value.format(shownClock)
            val local = value.atOffset(ZoneOffset.UTC).atZoneSameInstant(zone)
            val ambiguous = zone.rules.getValidOffsets(local.toLocalDateTime()).size > 1
            return local.format(shownClock) + if (ambiguous) " " + local.offset.id else ""
        }
        val period = time(date) + if (end == null) "" else " – " + time(end.date)
        return period + if (utc) " · " + zone.id else " · Ortszeit"
    }
}
