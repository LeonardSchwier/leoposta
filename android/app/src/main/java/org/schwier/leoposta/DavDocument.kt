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

internal fun unescapeDavText(value: String) = value.replace(Regex("""\\([,;\\nN])""")) {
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

private fun uriPrefix(name: String, value: String): String {
    val scheme = when (name) {
        "EMAIL" -> "mailto:"
        "TEL" -> "tel:"
        else -> return ""
    }
    return if (value.startsWith(scheme, true)) value.take(scheme.length) else ""
}

private val fullDate = Regex("""[0-9]{8}|[0-9]{4}-[0-9]{2}-[0-9]{2}""")

private fun birthday(value: String): LocalDate? {
    if (!fullDate.matches(value)) return null
    return try {
        LocalDate.parse(value.replace("-", ""), DateTimeFormatter.BASIC_ISO_DATE)
    } catch (_: DateTimeException) {
        null
    }
}

internal fun contactSeparator(line: String): Int {
    var quoted = false
    for (i in line.indices) when (line[i]) {
        '"' -> quoted = !quoted
        ':' -> if (!quoted) return i
    }
    return -1
}

private fun group(line: String): String = line.substringBefore(';').substringBefore(':').substringBefore('.', "").uppercase()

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

    internal fun position(name: String): Int? = indexes[name]?.singleOrNull()

    fun property(name: String): String = indexes[name]?.firstOrNull()?.let { lines[it] }.orEmpty()

    internal fun properties(name: String) = indexes[name].orEmpty().asSequence().map { lines[it] }

    fun values(name: String): List<String> = properties(name).map { line ->
        val colon = if (kind == DavKind.Event) line.indexOf(':') else contactSeparator(line)
        val value = if (colon < 0) "" else line.substring(colon + 1)
        if (kind == DavKind.Contact) when (name) {
            "EMAIL", "TEL" -> return@map unescapeDavText(value.drop(uriPrefix(name, value).length))
            "BDAY" -> return@map birthday(value)?.toString() ?: value
        }
        if (name in dates) runCatching {
            if ('T' in value) LocalDateTime.parse(value.removeSuffix("Z"), compact).format(display) +
                if (value.endsWith('Z')) "Z" else ""
            else LocalDate.parse(value, DateTimeFormatter.BASIC_ISO_DATE).toString()
        }.getOrDefault(value) else unescapeDavText(value)
    }.toList()

    fun field(name: String) = values(name).firstOrNull().orEmpty()

    fun occurrences(start: LocalDate, until: LocalDate): List<LocalDate> =
        days(start, until).map { it.date }

    fun days(start: LocalDate, until: LocalDate): List<DavDay> = days(start, until) {}

    fun days(start: LocalDate, until: LocalDate, onLimit: () -> Unit = {}, checkActive: () -> Unit): List<DavDay> {
        if (kind == DavKind.Contact) return emptyList()
        return try {
            calendar.days(start, until, onLimit, checkActive)
        } catch (_: java.time.DateTimeException) {
            onLimit()
            emptyList()
        } catch (_: IllegalArgumentException) {
            onLimit()
            emptyList()
        }
    }

    private val calendar by lazy { DavSeries(this) }

    fun instance(original: LocalDate) = calendar.instance(original)
    fun changeOccurrence(original: LocalDate, changes: Map<String, String>?) = calendar.change(original, changes)
    fun canEditOccurrence() = kind == DavKind.Event && calendar.editable
    fun renderSeries(changes: Map<String, String>) = calendar.renderMaster(changes)

    private val v4 by lazy { kind == DavKind.Contact && field("VERSION") == "4.0" }

    private fun newPrefix(name: String) = when (name) {
        "EMAIL" -> if (v4) "EMAIL" else "EMAIL;TYPE=INTERNET"
        "TEL" -> if (v4) "TEL;TYPE=cell" else "TEL;TYPE=CELL"
        else -> name
    }

    private fun clearOrphanLabels(out: MutableList<String>, removed: Set<String>) {
        val orphaned = removed.toMutableSet()
        for (name in listOf("TEL", "EMAIL", "PHOTO", "ADR", "URL", "IMPP", "X-ABRELATEDNAMES", "X-SOCIALPROFILE", "X-ABDATE")) {
            for (index in indexes[name].orEmpty()) orphaned.remove(group(out[index]))
        }
        for (name in listOf("X-ABLABEL", "X-ABADR")) {
            for (index in indexes[name].orEmpty()) if (group(out[index]) in orphaned) out[index] = ""
        }
    }

    fun render(changes: Map<String, String>): String = when {
        kind == DavKind.Task -> renderTask(this, changes).wire
        writable && hasSeriesDates -> renderSeries(changes)
        else -> render(changes, ContactPhotoEdit.Keep)
    }

    internal fun render(changes: Map<String, String>, photo: ContactPhotoEdit): String {
        require(writable)
        val out = lines.toMutableList()
        val additions = mutableListOf<String>()
        val removed = mutableSetOf<String>()
        if (photo != ContactPhotoEdit.Keep) {
            require(kind == DavKind.Contact)
            for (index in indexes["PHOTO"].orEmpty()) {
                removed.add(group(lines[index]))
                out[index] = ""
            }
            if (photo is ContactPhotoEdit.Replace) additions.add(photo.photo.property(v4))
        }
        val originals = mutableMapOf<String, List<String>>()
        val ordered = if (kind == DavKind.Contact) {
            changes.entries.sortedBy { it.key.substringAfter('#', "0").toInt() }
        } else changes.entries
        for ((fieldKey, value) in ordered) {
            val name = fieldKey.substringBefore('#')
            val position = if ('#' in fieldKey) fieldKey.substringAfter('#').toInt() else 0
            require(position in 0..32 && (position == 0 || name in listOf("TEL", "EMAIL")))
            require(name in kind.fields && (kind == DavKind.Contact || value.length <= 8192))
            if (value == originals.getOrPut(name) { values(name) }.getOrNull(position).orEmpty()) continue
            require(value.length <= 8192)
            require(value.none { it.isISOControl() && !(it == '\n' && name in setOf("NOTE", "DESCRIPTION")) })
            val index = indexes[name]?.getOrNull(position)
            val original = index?.let { lines[it] }.orEmpty()
            val colon = if (kind == DavKind.Event) original.indexOf(':') else contactSeparator(original)
            var prefix = if (index == null) newPrefix(name) else if (colon < 0) original else original.take(colon)
            val scheme = if (colon < 0) "" else uriPrefix(name, original.substring(colon + 1))
            val encoded = when {
                value.isEmpty() -> ""
                kind == DavKind.Contact && name == "BDAY" -> {
                    val date = requireNotNull(birthday(value))
                    prefix = prefix.replace(Regex("""(?i);VALUE=text(?=;|$)"""), "")
                    if (v4) date.format(DateTimeFormatter.BASIC_ISO_DATE) else date.toString()
                }
                name in dates -> {
                    val date = try { normalizeDate(value) } catch (e: java.time.DateTimeException) { throw IllegalArgumentException(e) }
                    if ("TZID=" in prefix.uppercase()) require('T' in date && !date.endsWith('Z'))
                    else if (kind == DavKind.Task && index != null) {
                        require(colon >= 0)
                        val wasTimed = 'T' in original.substring(colon + 1)
                        if (wasTimed != ('T' in date)) {
                            val simple = prefix.split(';').drop(1)
                            require(simple.all { it.uppercase() in setOf("VALUE=DATE", "VALUE=DATE-TIME") })
                            prefix = if ('T' in date) name else "$name;VALUE=DATE"
                        }
                    } else prefix = if ('T' in date) name else "$name;VALUE=DATE"
                    date
                }
                name == "RRULE" -> checkedRule(value)
                name == "STATUS" -> {
                    require(value in listOf("COMPLETED", "NEEDS-ACTION", "IN-PROCESS", "CANCELLED"))
                    value
                }
                name == "EMAIL" -> InternetAddress(value, true).also { it.validate() }.address
                name == "TEL" && scheme.isNotEmpty() -> {
                    java.net.URI.create(scheme + value)
                    value
                }
                else -> value.replace("\\", "\\\\").replace(",", "\\,").replace(";", "\\;").replace("\n", "\\n")
            }
            val line = if (encoded.isEmpty()) "" else "$prefix:$scheme$encoded"
            if (line.isEmpty() && name in listOf("EMAIL", "TEL")) removed.add(group(original))
            if (index == null) additions.add(line) else out[index] = line
        }
        removed.remove("")
        if (removed.isNotEmpty()) clearOrphanLabels(out, removed)
        val before = if (kind == DavKind.Task) master.firstOrNull { lines[it].equals("BEGIN:VALARM", true) } else null
        out.addAll(before ?: end, additions)
        val content = fileWire(out.filter(String::isNotBlank))
        val parsed = DavDocument(content, kind)
        require(parsed.field(if (kind == DavKind.Contact) "FN" else "SUMMARY").isNotBlank())
        if (kind == DavKind.Event) {
            val start = parsed.field("DTSTART")
            val finish = parsed.field("DTEND")
            require(start.isNotBlank())
            if (finish.isNotBlank()) {
                require("DURATION" !in indexes)
                parsed.requireEventInterval(this)
            }
        }
        return content
    }
}

internal fun newDav(kind: DavKind, fields: Map<String, String>): String =
    if (kind == DavKind.Task) renderTask(null, fields).wire else emptyDav(kind).render(fields)

internal fun emptyDav(kind: DavKind): DavDocument {
    val uid = UUID.randomUUID()
    val stamp = LocalDateTime.now(ZoneOffset.UTC).format(compact)
    val raw = if (kind == DavKind.Contact) {
        "BEGIN:VCARD\nVERSION:3.0\nUID:$uid\nN:;;;;\nEND:VCARD\n"
    } else {
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Leoposta//Android//DE\nBEGIN:${kind.component}\nUID:$uid\nDTSTAMP:${stamp}Z\nEND:${kind.component}\nEND:VCALENDAR\n"
    }
    return DavDocument(raw, kind)
}
