package org.schwier.leoposta

import java.time.Duration
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.time.format.ResolverStyle

private val utcTrigger = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss'Z'").withResolverStyle(ResolverStyle.STRICT)
private val triggerValue = Regex("[0-9]{8}T[0-9]{6}Z")
private val relativeValue = Regex("""[+-]?P(?:[0-9]{1,6}W|(?:[0-9]{1,6}D)?(?:T(?:[0-9]{1,8}H)?(?:[0-9]{1,8}M)?(?:[0-9]{1,8}S)?)?)""")
private val triggerOptions = setOf("RELATED=END", "RELATED=START", "VALUE=DURATION")
private const val maxReminder = 525600

private fun validDuration(value: String): Boolean {
    if (!relativeValue.matches(value) || value.endsWith('P') || value.endsWith('T')) return false
    return 'H' !in value || 'S' !in value || 'M' in value
}

private fun reminderMinutes(line: String): String? {
    val params = line.substringBefore(':').uppercase().split(';')
    if (params.first() != "TRIGGER" || params.size !in 2..3 || params.count { it == "RELATED=END" } != 1 ||
        params.drop(1).any { it != "RELATED=END" && it != "VALUE=DURATION" }) return null
    val value = line.substringAfter(':', "")
    if (!validDuration(value) || value.endsWith('W')) return null
    val seconds = Duration.parse(value).seconds
    if (seconds !in -maxReminder * 60L..0L || seconds % 60 != 0L) return null
    return (-seconds / 60).toString()
}

internal class TaskAlarms(private val doc: DavDocument) {
    private val lines = doc.lines
    private val ranges = davRanges(lines, "VALARM").filter { it.first in doc.master }.also { alarms ->
        require(alarms.size <= 64 && alarms.all { it.last in doc.master })
    }

    private fun keys(range: IntRange, name: String) = range.filter { key(lines[it]) == name }

    fun independentOfStart() = ranges.all { alarm ->
        val index = keys(alarm, "TRIGGER").singleOrNull() ?: return@all false
        val prefix = lines[index].substringBefore(':').uppercase()
        prefix == "TRIGGER;VALUE=DATE-TIME" || "RELATED=END" in prefix.split(';')
    }

    fun editable(): String? {
        if (ranges.isEmpty()) return ""
        val range = ranges.singleOrNull() ?: return null
        if (range.last - range.first != 4) return null
        if (keys(range, "ACTION").singleOrNull()?.let { lines[it].equals("ACTION:DISPLAY", true) } != true) return null
        if (keys(range, "DESCRIPTION").size != 1) return null
        val trigger = keys(range, "TRIGGER").singleOrNull() ?: return null
        return reminderMinutes(lines[trigger])
    }

    fun apply(out: MutableList<String>, minutes: String?, shift: Long?, hasEnd: Boolean): List<String> {
        if (minutes != null) {
            require(editable() != null)
            val alarm = ranges.singleOrNull()
            if (minutes.isEmpty()) {
                alarm?.forEach { out[it] = "" }
                return emptyList()
            }
            require(hasEnd && minutes.length <= 6 && minutes.all { it in '0'..'9' })
            val amount = minutes.toInt()
            require(amount in 0..maxReminder)
            val value = if (amount == 0) "PT0M" else "-PT${amount}M"
            if (alarm == null) return listOf("BEGIN:VALARM", "ACTION:DISPLAY", "DESCRIPTION:Reminder",
                "TRIGGER;RELATED=END:$value", "END:VALARM")
            val index = keys(alarm, "TRIGGER").single()
            out[index] = lines[index].substringBefore(':') + ":" + value
            return emptyList()
        }
        for (alarm in ranges) {
            val triggers = keys(alarm, "TRIGGER")
            if (!hasEnd) require(triggers.none { lines[it].substringBefore(':').contains("RELATED=END", true) })
            if (shift == null) continue
            val index = requireNotNull(triggers.singleOrNull())
            val original = lines[index]
            val prefix = original.substringBefore(':')
            val value = original.substringAfter(':', "")
            if (prefix.equals("TRIGGER;VALUE=DATE-TIME", true)) {
                require(triggerValue.matches(value))
                val moved = LocalDateTime.parse(value, utcTrigger).plusSeconds(shift)
                require(moved.year in 1..9999)
                out[index] = prefix + ":" + moved.format(utcTrigger)
            } else {
                val parts = prefix.uppercase().split(';')
                val options = parts.drop(1)
                require(parts.first() == "TRIGGER" && options.all { it in triggerOptions } &&
                    options.distinctBy { it.substringBefore('=') }.size == options.size && validDuration(value))
            }
        }
        return emptyList()
    }
}

internal fun taskReminder(doc: DavDocument?): String? = try {
    if (doc == null) "" else TaskAlarms(doc).editable()
} catch (_: IllegalArgumentException) {
    null
} catch (_: java.time.DateTimeException) {
    null
}
