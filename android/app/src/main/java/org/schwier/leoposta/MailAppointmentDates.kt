package org.schwier.leoposta

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset

internal object MailAppointmentDates {
    private val months = listOf(
        "januar jänner january jan", "februar february feb", "märz march mär mar", "april apr",
        "mai may", "juni june jun", "juli july jul", "august aug", "september sep sept",
        "oktober october okt oct", "november nov", "dezember december dez dec"
    ).flatMapIndexed { i, names -> names.split(' ').map { it to i + 1 } }.toMap()
    private val ordinals = setOf("st", "nd", "rd", "th")
    private val german = setOf("um", "gegen", "ab")
    private val fillers = german + setOf(",", "at", "von", "from", "den", "|", "-", "–", "—", ":", "·", "(", "uhrzeit", "time", "zeit", "beginn", "start")
    private val ranges = setOf("-", "–", "—", "bis", "to", "until", "till", "und", "and")
    private val zones = mapOf("utc" to 0, "gmt" to 0, "cet" to 60, "mez" to 60, "cest" to 120, "mesz" to 120)
    private val afterAm = setOf("on", "at", "and", "to", "until", "till", "sharp") + zones.keys
    private val headers = listOf("gesendet:", "sent:", "datum:", "date:")
    private val unsupported = setOf("Eastern", "Pacific", "Central", "Mountain", "ET", "PT", "CT", "MT", "MSK")
    private val tokens = Regex("""[0-9]++|\p{L}++|\n|[^\s\u00a0\u202f]""")

    private fun own(text: String): String = buildString {
        val lines = text.take(40_000).lines()
        for ((i, line) in lines.withIndex()) {
            val trimmed = line.trim()
            if (trimmed == "--" || trimmed.startsWith("-----") || trimmed.length >= 8 && trimmed.all { it == '_' }) break
            val lower = trimmed.trimStart('*').lowercase()
            if (lower.endsWith(':') && (lower.startsWith("on ") && " wrote" in lower || lower.startsWith("am ") && " schrieb" in lower)) break
            if (lower.startsWith("von:") || lower.startsWith("from:")) {
                if ((i + 1 until minOf(lines.size, i + 5)).any { n ->
                        val next = lines[n].trimStart().trimStart('*').lowercase()
                        headers.any { next.startsWith(it) }
                    }) break
            }
            if (!trimmed.startsWith('>')) append(line)
            append('\n')
        }
    }

    private class Token(val raw: String, val at: Int, val glued: Boolean) {
        val word = raw.lowercase()
    }

    private class Clock(val hour: Int, val minute: Int, val marked: Boolean, val period: String) {
        fun minutes(meridiem: String = period): Int? {
            if (minute > 59) return null
            if (meridiem.isEmpty()) return if (hour < 24) hour * 60 + minute else null
            if (hour !in 1..12) return null
            return (hour % 12) * 60 + minute + if (meridiem == "pm") 720 else 0
        }
    }

    private class Cursor(private val list: List<Token>, var i: Int) {
        private fun raw(delta: Int = 0) = list.getOrNull(i + delta)?.raw.orEmpty()
        private fun word(delta: Int = 0) = list.getOrNull(i + delta)?.word.orEmpty()
        private fun glued(delta: Int = 0) = list.getOrNull(i + delta)?.glued == true
        private fun number(width: IntRange = 1..2, delta: Int = 0): Int? {
            val t = raw(delta)
            return if (t.length in width && t.first() in '0'..'9') t.toIntOrNull() else null
        }
        private fun month() = if (raw().firstOrNull()?.isUpperCase() == true) months[word()] else null

        fun date(today: LocalDate): LocalDate? {
            if (glued() && raw(-1) in listOf(".", "/", "-", ":")) return null
            val first = number(1..4)
            val day: Int
            val month: Int
            var year: Int? = null
            when {
                first != null && raw().length == 4 && raw(1) == "-" && raw(3) == "-" -> {
                    if (!(1..4).all { glued(it) }) return null
                    year = first
                    month = number(2..2, 2) ?: return null
                    day = number(2..2, 4) ?: return null
                    i += 5
                }
                first != null && raw().length <= 2 && raw(1) == "." && glued(1) && glued(2) && number(delta = 2) != null -> {
                    day = first
                    month = number(delta = 2) ?: return null
                    if (raw(3) != "." || !glued(3)) return null
                    i += 4
                    if (glued() && raw().firstOrNull()?.isDigit() == true) {
                        year = number(4..4) ?: return null
                        i++
                    }
                }
                else -> {
                    if (first != null) {
                        day = number() ?: return null
                        i++
                        if (glued() && (word() in ordinals || raw() == ".")) i++
                        if (word() == "of") i++
                        month = month() ?: return null
                        i++
                        if (glued() && raw() == ".") i++
                    } else {
                        month = month() ?: return null
                        i++
                        if (glued() && raw() == ".") i++
                        day = number() ?: return null
                        i++
                        if (glued() && word() in ordinals) i++
                        if (glued() && (raw() == ":" || raw() == "." && glued(1))) return null
                    }
                    val comma = if (raw() == ",") 1 else 0
                    year = number(4..4, comma)
                    if (year != null) i += comma + 1
                }
            }
            if (month !in 1..12 || day !in 1..31) return null
            for (candidate in (year ?: today.year)..(year ?: today.year + 1)) {
                if (candidate !in 2000..2100) continue
                val date = LocalDate.of(candidate, month, 1)
                if (day > date.lengthOfMonth()) continue
                val actual = date.withDayOfMonth(day)
                if (year != null || actual >= today && actual <= today.plusDays(300)) return actual
            }
            return null
        }

        private fun clock(germanTime: Boolean): Clock? {
            val hour = number() ?: return null
            i++
            var marked = false
            var minute = 0
            if (glued() && (raw() == ":" || raw() == ".") && glued(1)) {
                val digits = number(2..2, 1)
                if (digits != null) {
                    minute = digits
                    marked = raw() == ":"
                    i += 2
                } else if (raw() == ":") return null
            }
            val suffix = word()
            val english = glued() || raw() == "AM" || !germanTime &&
                (word(1) in afterAm || raw(1).firstOrNull()?.isLetterOrDigit() != true)
            if (suffix == "pm" || suffix == "am" && hour in 1..12 && english) {
                i++
                return Clock(hour, minute, true, suffix)
            }
            if ((suffix == "p" || suffix == "a") && raw(1) == "." && glued(1) && word(2) == "m") {
                i += 3
                if (raw() == "." && glued()) i++
                return Clock(hour, minute, true, suffix + "m")
            }
            if (suffix == "uhr" || suffix == "h" && glued()) {
                marked = true
                i++
            }
            return Clock(hour, minute, marked, "")
        }

        private fun numericOffset() = (raw() == "-" || raw() == "+") && glued(1) &&
            (raw(1).length == 4 || raw(2) == ":" && glued(2) || raw() == "+" && number(delta = 1) != null)

        private fun offset(): Int? {
            if (raw() == "(" || raw() == "[") i++
            val token = raw()
            if (token == "Z") return 0
            val base = zones[word()]
            if (base == null) {
                if (numericOffset() || raw(1) == "/" || word(1) == "time") return null
                if (token in unsupported) return null
                if (token.length in 3..5 && token.all { it.isUpperCase() } && token.endsWith("T")) return null
                return FLOATING
            }
            i++
            if (raw() != "+" && raw() != "-") return base
            if (base != 0 || !glued() || !glued(1)) return null
            val sign = if (raw() == "-") -1 else 1
            i++
            val hours: Int
            val minutes: Int
            if (number(4..4) != null) {
                hours = raw().take(2).toInt()
                minutes = raw().takeLast(2).toInt()
                i++
            } else {
                hours = number() ?: return null
                i++
                minutes = if (raw() == ":") {
                    if (!glued() || !glued(1)) return null
                    i++
                    val n = number(2..2) ?: return null
                    i++
                    n
                } else 0
            }
            if (minutes > 59 || hours * 60 + minutes > 840 || raw() == ":" || glued() && raw().firstOrNull()?.isLetter() == true) return null
            return sign * (hours * 60 + minutes)
        }

        fun time(day: LocalDate, sent: Long, id: String, title: String, context: String): MailAppointment? {
            var germanTime = false
            var newline = false
            for (skip in 0..5) {
                if (raw() == "\n") {
                    if (newline) return null
                    newline = true
                } else if (word() in fillers) {
                    if (word() in german) germanTime = true
                } else break
                i++
            }
            val from = clock(germanTime) ?: return null
            if (!glued() && numericOffset()) return null
            var to: Clock? = null
            if (word() in ranges) {
                val separator = i++
                to = clock(germanTime)?.takeIf { it.marked }
                if (to == null) i = separator
            }
            if (!from.marked && to == null) return null
            val period = if (!from.marked && to != null && to.period.isNotEmpty()) {
                if (from.hour <= to.hour % 12 || from.hour == 12) to.period else "am"
            } else from.period
            val start = from.minutes(period) ?: return null
            val shift = offset() ?: return null
            val origin = day.atStartOfDay().minusMinutes(if (shift == FLOATING) 0L else shift.toLong())
            val begin = origin.plusMinutes(start.toLong())
            if (begin.toInstant(ZoneOffset.UTC).toEpochMilli() <= sent + 7_200_000L) return null
            val finish = if (to == null) begin.plusHours(1) else {
                val end = to.minutes() ?: return null
                origin.plusMinutes(end.toLong()).let { if (it <= begin) it.plusDays(1) else it }
            }
            return MailAppointments.create(id, title, begin, finish, shift != FLOATING, context = context)
        }
    }

    private const val FLOATING = Int.MIN_VALUE

    fun find(input: String, sent: Long, id: String, title: String): List<MailAppointment> {
        val today = Instant.ofEpochMilli(sent).atOffset(ZoneOffset.UTC).toLocalDate()
        if (today.year !in 1970..2100) return emptyList()
        val text = own(input)
        val list = mutableListOf<Token>()
        var previous = -1
        for (match in tokens.findAll(text)) {
            list.add(Token(match.value, match.range.first, previous == match.range.first))
            previous = if (match.value == "\n") -1 else match.range.last + 1
        }
        val found = mutableListOf<MailAppointment>()
        var i = 0
        while (i < list.size && found.size < 3) {
            val at = list[i].at
            val cursor = Cursor(list, i++)
            val date = cursor.date(today) ?: continue
            i = cursor.i
            val excerpt = text.substring(maxOf(at - 80, 0), minOf(text.length, at + 80))
            val context = excerpt.substring(0, minOf(at, 80)).substringAfterLast('\n') +
                excerpt.drop(minOf(at, 80)).substringBefore('\n')
            val event = cursor.time(date, sent, id, title, context.trim()) ?: continue
            if (found.none { it.start == event.start }) found.add(event)
        }
        return found
    }
}
