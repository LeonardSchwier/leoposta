package org.schwier.leoposta

import java.time.DateTimeException
import java.time.Duration
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.time.format.ResolverStyle
import java.util.Locale
import kotlin.math.roundToInt

private val calendarTime = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss", Locale.ROOT).withResolverStyle(ResolverStyle.STRICT)
private val formTime = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss", Locale.ROOT)

internal fun LocalDateTime.unambiguous(zone: ZoneId) = zone.rules.getValidOffsets(this).size == 1

internal class AgendaStamp(val value: LocalDateTime, val allDay: Boolean, val zone: ZoneId?, val utc: Boolean) {
    fun resolved(days: Long, device: ZoneId): ZonedDateTime? {
        if (allDay) return null
        val wall = value.plusDays(days)
        val source = zone ?: device
        val offsets = source.rules.getValidOffsets(wall)
        if (source == device && offsets.size == 2) return null
        val offset = requireNotNull(offsets.singleOrNull())
        return wall.atOffset(offset).atZoneSameInstant(device)
    }

    fun local(days: Long, device: ZoneId): LocalDateTime =
        resolved(days, device)?.toLocalDateTime() ?: value.plusDays(days)

    fun field(local: LocalDateTime, device: ZoneId): String {
        require(local.unambiguous(device))
        val source = zone ?: device
        val converted = local.atZone(device).withZoneSameInstant(source).toLocalDateTime()
        require(converted.year in 1..9999 && converted.unambiguous(source))
        return converted.format(formTime) + if (utc) "Z" else ""
    }

    fun matches(other: AgendaStamp) = allDay == other.allDay && zone == other.zone && utc == other.utc

    companion object {
        fun read(line: String): AgendaStamp {
            val head = line.substringBefore(':').split(';').drop(1)
            val properties = head.associate { it.substringBefore('=').uppercase() to it.substringAfter('=', "") }
            require(properties.size == head.size && properties.keys.all { it == "VALUE" || it == "TZID" })
            val raw = line.substringAfter(':', "")
            val utc = raw.endsWith('Z')
            val zone = properties["TZID"]?.let {
                require(!utc)
                ZoneId.of(it.removeSurrounding("\""))
            } ?: if (utc) ZoneOffset.UTC else null
            val dateOnly = raw.length == 8
            val time = if (dateOnly) {
                require(zone == null && properties["VALUE"]?.uppercase() in listOf(null, "DATE"))
                LocalDate.parse(raw, DateTimeFormatter.BASIC_ISO_DATE).atStartOfDay()
            } else {
                require(raw.removeSuffix("Z").length == 15 && properties["VALUE"]?.uppercase() in listOf(null, "DATE-TIME"))
                LocalDateTime.parse(raw.removeSuffix("Z"), calendarTime)
            }
            require(time.year in 1..9999)
            return AgendaStamp(time, dateOnly, zone, utc)
        }
    }
}

internal object AgendaShift {
    fun defaults(date: LocalDate, hour: Int): Map<String, String> {
        require(hour in 0..23 && date.year in 1..9999)
        val start = date.atTime(hour, 0)
        val end = start.plusHours(1)
        require(end.year <= 9999)
        return mapOf("DTSTART" to start.format(formTime), "DTEND" to end.format(formTime))
    }

    fun snap(pixels: Float, hourPixels: Float): Int {
        if (!pixels.isFinite() || !hourPixels.isFinite() || hourPixels <= 0f) return 0
        val quarters = pixels.toDouble() * 4 / hourPixels
        if (quarters !in -143165576.0..143165576.0) return 0
        return quarters.roundToInt() * 15
    }

    private val unsupported = setOf("RRULE", "EXRULE", "RDATE", "EXDATE", "RECURRENCE-ID", "DURATION", "ATTENDEE", "ORGANIZER", "METHOD")

    fun canShift(item: AgendaItem, zone: ZoneId): Boolean {
        val doc = item.row.document
        if (item.allDay || item.startOffset != null || item.endOffset != null || item.viewZone != zone || doc.kind != DavKind.Event || !doc.writable ||
            doc !== item.occurrence.document || item.occurrence.date != item.occurrence.original ||
            doc.position("UID") == null || doc.field("UID").isBlank() || doc.field("SUMMARY").isBlank() ||
            doc.lines.any { key(it) in unsupported }) return false
        if (doc.position("DTSTART") == null || doc.position("DTEND") == null) return false
        return try {
            Dav.strong(item.row.etag)
            val start = AgendaStamp.read(doc.property("DTSTART"))
            val end = AgendaStamp.read(doc.property("DTEND"))
            !start.allDay && start.matches(end) && item.start < item.end &&
                start.local(0, zone) == item.start && end.local(0, zone) == item.end &&
                item.start.unambiguous(zone) && item.end.unambiguous(zone) &&
                start.value.unambiguous(start.zone ?: zone) && end.value.unambiguous(end.zone ?: zone)
        } catch (_: IllegalArgumentException) {
            false
        } catch (_: DateTimeException) {
            false
        }
    }

    fun changes(item: AgendaItem, days: Int, minutes: Int, resize: Boolean, zone: ZoneId): Map<String, String>? {
        if (!canShift(item, zone) || minutes % 15 != 0 || days == 0 && minutes == 0) return null
        return try {
            val source = AgendaStamp.read(item.row.document.property("DTSTART"))
            val delta = days * 1440L + minutes
            val start = if (resize) item.start else item.start.plusMinutes(delta)
            if (!start.unambiguous(zone)) return null
            val instant = start.atZone(zone)
            val end = if (resize) {
                val proposed = item.end.plusMinutes(delta)
                if (!proposed.unambiguous(zone)) return null
                val shortest = instant.plusMinutes(15).toLocalDateTime()
                maxOf(proposed, shortest)
            } else {
                val elapsed = Duration.between(item.start.atZone(zone), item.end.atZone(zone))
                instant.plus(elapsed).toLocalDateTime()
            }
            if (end <= start || !end.unambiguous(zone) || start == item.start && end == item.end) return null
            buildMap {
                if (!resize) put("DTSTART", source.field(start, zone))
                put("DTEND", source.field(end, zone))
            }
        } catch (_: DateTimeException) {
            null
        } catch (_: IllegalArgumentException) {
            null
        }
    }
}
