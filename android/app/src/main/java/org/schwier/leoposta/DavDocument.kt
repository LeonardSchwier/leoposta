package org.schwier.leoposta

import java.time.*
import java.time.format.DateTimeFormatter
import java.util.UUID
import javax.mail.internet.InternetAddress

internal enum class DavKind(val component: String, val label: String, val fields: Map<String, String>) {
    Contact("VCARD", "Kontakte", linkedMapOf("FN" to "Name", "EMAIL" to "E-Mail", "TEL" to "Telefon",
        "ORG" to "Organisation", "BDAY" to "Geburtstag", "NOTE" to "Notizen")),
    Event("VEVENT", "Kalender", linkedMapOf("SUMMARY" to "Titel", "DTSTART" to "Beginn", "DTEND" to "Ende (exklusiv)",
        "LOCATION" to "Ort", "DESCRIPTION" to "Notizen", "RRULE" to "Wiederholung")),
    Task("VTODO", "Aufgaben", linkedMapOf("SUMMARY" to "Aufgabe", "DUE" to "Fällig", "DESCRIPTION" to "Notizen",
        "STATUS" to "Status", "RRULE" to "Wiederholung"))
}

private val compact = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss")
private val display = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss")
private val dates = setOf("DTSTART", "DTEND", "BDAY", "DUE")

private fun normalizeDate(value: String): String {
    val utc = value.endsWith('Z')
    val text = value.removeSuffix("Z").replace(' ', 'T')
    if ('T' !in text) return LocalDate.parse(text.replace("-", ""), DateTimeFormatter.BASIC_ISO_DATE)
        .format(DateTimeFormatter.BASIC_ISO_DATE)
    return LocalDateTime.parse(text).format(compact) + if (utc) "Z" else ""
}

private fun unescape(value: String) = value.replace(Regex("""\\([,;\\nN])""")) {
    if (it.groupValues[1].equals("n", true)) "\n" else it.groupValues[1]
}

internal fun key(line: String) = line.substringBefore(':').substringBefore(';').substringAfterLast('.').uppercase()

internal fun fold(line: String): String {
    if (line.length <= 18) return line
    val out = StringBuilder()
    var bytes = 0
    var index = 0
    while (index < line.length) {
        val code = line.codePointAt(index)
        val width = when {
            code < 128 -> 1
            code < 2048 -> 2
            code < 65536 -> 3
            else -> 4
        }
        if (bytes + width > 75) {
            out.append("\r\n ")
            bytes = 1
        }
        out.appendCodePoint(code)
        index += Character.charCount(code)
        bytes += width
    }
    return out.toString()
}

internal class DavDocument(val raw: String, val kind: DavKind) {
    internal val lines = unfoldDav(raw)
    internal val components by lazy { davRanges(lines, kind.component) }
    internal val master by lazy { components.firstOrNull { part ->
        part.none { key(lines[it]) == "RECURRENCE-ID" }
    } ?: components.first() }
    private val indexes = mutableMapOf<String, MutableList<Int>>()
    private var end = -1
    val writable: Boolean

    init {
        var count = 0
        var depth = 0
        var inside = false
        for ((i, line) in lines.withIndex()) {
            when {
                line.startsWith("BEGIN:", true) -> {
                    if (line.substringAfter(':').equals(kind.component, true)) {
                        count++
                        inside = true
                    } else if (inside) depth++
                }
                line.startsWith("END:", true) && inside -> {
                    if (depth > 0) depth-- else {
                        require(line.substringAfter(':').equals(kind.component, true))
                        end = i
                        inside = false
                    }
                }
                inside && depth == 0 && (kind == DavKind.Contact || i in master) -> indexes.getOrPut(key(line)) { mutableListOf() }.add(i)
            }
        }
        require(count > 0 && !inside && end >= 0 && count <= 1000)
        writable = count == 1 && "RECURRENCE-ID" !in indexes && "UID" in indexes &&
            lines.count { it.equals("BEGIN:VEVENT", true) || it.equals("BEGIN:VTODO", true) || it.equals("BEGIN:VCARD", true) } == 1
    }

    fun property(name: String): String = indexes[name]?.firstOrNull()?.let { lines[it] }.orEmpty()

    fun values(name: String): List<String> = indexes[name].orEmpty().map { index ->
        val value = lines[index].substringAfter(':', "")
        if (name in dates) runCatching {
            if ('T' in value) LocalDateTime.parse(value.removeSuffix("Z"), compact).format(display) +
                if (value.endsWith('Z')) "Z" else ""
            else LocalDate.parse(value, DateTimeFormatter.BASIC_ISO_DATE).toString()
        }.getOrDefault(value) else unescape(value)
    }

    fun field(name: String) = values(name).firstOrNull().orEmpty()

    fun occurrences(start: LocalDate, until: LocalDate): List<LocalDate> =
        days(start, until).map { it.date }

    fun days(start: LocalDate, until: LocalDate): List<DavDay> {
        if (kind == DavKind.Contact) return emptyList()
        return calendar.days(start, until)
    }

    private val calendar by lazy { DavSeries(this) }

    fun instance(original: LocalDate) = calendar.instance(original)
    fun changeOccurrence(original: LocalDate, changes: Map<String, String>?) = calendar.change(original, changes)
    fun canEditOccurrence() = kind == DavKind.Event && calendar.editable
    fun renderSeries(changes: Map<String, String>) = calendar.renderMaster(changes)

    fun render(changes: Map<String, String>): String {
        require(writable)
        val out = lines.toMutableList()
        val additions = mutableListOf<String>()
        for ((fieldKey, value) in changes) {
            val name = fieldKey.substringBefore('#')
            val position = if ('#' in fieldKey) fieldKey.substringAfter('#').toInt() else 0
            require(position in 0..32 && (position == 0 || name in listOf("TEL", "EMAIL")))
            require(name in kind.fields && value.length <= 8192)
            if (value == values(name).getOrNull(position).orEmpty()) continue
            require(value.none { it.isISOControl() && !(it == '\n' && name in setOf("NOTE", "DESCRIPTION")) })
            val index = indexes[name]?.getOrNull(position)
            var prefix = index?.let { lines[it].substringBefore(':') } ?: name
            val encoded = when {
                value.isEmpty() -> ""
                name in dates -> {
                    val date = try { normalizeDate(value) } catch (e: java.time.DateTimeException) { throw IllegalArgumentException(e) }
                    if (name != "BDAY") {
                        if ("TZID=" in prefix.uppercase()) require('T' in date && !date.endsWith('Z'))
                        else prefix = if ('T' in date) name else "$name;VALUE=DATE"
                    }
                    date
                }
                name == "RRULE" -> checkedRule(value)
                name == "STATUS" -> {
                    require(value in listOf("COMPLETED", "NEEDS-ACTION", "IN-PROCESS", "CANCELLED"))
                    value
                }
                name == "EMAIL" -> InternetAddress(value, true).also { it.validate() }.address
                else -> value.replace("\\", "\\\\").replace(",", "\\,").replace(";", "\\;").replace("\n", "\\n")
            }
            val line = if (encoded.isEmpty()) "" else "$prefix:$encoded"
            if (index == null) additions.add(line) else out[index] = line
        }
        out.addAll(end, additions)
        val content = out.filter(String::isNotBlank).joinToString("\r\n", postfix = "\r\n") { fold(it) }
        val parsed = DavDocument(content, kind)
        require(parsed.field(if (kind == DavKind.Contact) "FN" else "SUMMARY").isNotBlank())
        if (kind == DavKind.Event) {
            val start = parsed.field("DTSTART")
            val finish = parsed.field("DTEND")
            require(start.isNotBlank())
            if (finish.isNotBlank()) require(finish.length == start.length && finish > start && "DURATION" !in indexes)
        }
        return content
    }
}

internal fun newDav(kind: DavKind, fields: Map<String, String>): String {
    val uid = UUID.randomUUID()
    val stamp = LocalDateTime.now(ZoneOffset.UTC).format(compact)
    val raw = if (kind == DavKind.Contact) {
        "BEGIN:VCARD\nVERSION:3.0\nUID:$uid\nN:;;;;\nEND:VCARD\n"
    } else {
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Leoposta//Android//DE\nBEGIN:${kind.component}\nUID:$uid\nDTSTAMP:${stamp}Z\nEND:${kind.component}\nEND:VCALENDAR\n"
    }
    return DavDocument(raw, kind).render(fields)
}
