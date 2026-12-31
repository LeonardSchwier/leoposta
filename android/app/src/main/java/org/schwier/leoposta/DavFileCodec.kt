package org.schwier.leoposta

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.security.MessageDigest
import java.util.UUID

internal class DavFileRecord(val uid: String, val text: String)
internal class DavFileBatch(
    val records: List<DavFileRecord>,
    val rejected: Int,
    val duplicates: Int,
    val reasons: List<String>
)

internal object DavFileCodec {
    const val MAX_BYTES = 2 * 1024 * 1024

    fun parse(kind: DavKind, bytes: ByteArray): DavFileBatch {
        require(bytes.size in 1..MAX_BYTES)
        val text = try {
            Charsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: CharacterCodingException) {
            throw IllegalArgumentException("Ungültige UTF-8-Datei")
        }
        val blocks = readFile(kind, text)
        val batch = FileBatchBuilder()
        when (kind) {
            DavKind.Contact -> importCards(blocks, batch)
            DavKind.Event -> importEvents(blocks.single(), batch)
            DavKind.Task -> throw IllegalArgumentException()
        }
        return batch.finish()
    }

    private fun snapshot(kind: DavKind, documents: List<String>): List<FileBlock> {
        require(kind != DavKind.Task && documents.size <= 2000)
        var remaining = MAX_BYTES
        return documents.map { text ->
            require(text.length <= remaining)
            remaining -= text.toByteArray().size
            require(remaining >= 0)
            readFile(kind, text).singleOrNull() ?: throw IllegalArgumentException()
        }
    }

    fun eventSnapshot(documents: List<String>) = snapshot(DavKind.Event, documents)

    fun existingIds(kind: DavKind, documents: List<String>): Set<String> {
        val blocks = snapshot(kind, documents)
        return when (kind) {
            DavKind.Contact -> blocks.map { existingCardId(it) }.toSet()
            DavKind.Event -> blocks.flatMap { calendarEntries(it) }.map { requireNotNull(it.uid()) }.toSet()
            DavKind.Task -> throw IllegalArgumentException()
        }
    }

    fun export(kind: DavKind, documents: List<String>): ByteArray {
        require(documents.isNotEmpty())
        val blocks = snapshot(kind, documents)
        val result = when (kind) {
            DavKind.Contact -> blocks.joinToString("") {
                existingCardId(it)
                it.wire
            }
            DavKind.Event -> mergeCalendarFiles(blocks)
            DavKind.Task -> throw IllegalArgumentException()
        }
        return result.toByteArray().also { require(it.size <= MAX_BYTES) }
    }
}

internal class FileBatchBuilder {
    private val rows = linkedMapOf<String, DavFileRecord>()
    private val reasons = linkedSetOf<String>()
    private var remaining = DavFileCodec.MAX_BYTES
    private var rejected = 0
    var duplicates = 0

    fun reject(reason: String) {
        rejected++
        if (reasons.size < 3) reasons.add(reason)
    }

    fun add(uid: String, text: String) {
        if (uid in rows) {
            duplicates++
            return
        }
        remaining -= text.toByteArray().size
        require(remaining >= 0 && rows.size < 500)
        rows[uid] = DavFileRecord(uid, text)
    }

    fun finish() = DavFileBatch(rows.values.toList(), rejected, duplicates, reasons.toList())
}

internal fun fileWire(lines: List<String>) = lines.joinToString("\r\n", postfix = "\r\n") { fold(it) }

internal class FileBlock(val type: String) {
    val properties = mutableListOf<FileProperty>()
    val children = mutableListOf<FileBlock>()
    val wire: String by lazy {
        buildString {
            append("BEGIN:", type, "\r\n")
            properties.forEach { append(fold(it.raw), "\r\n") }
            children.forEach { append(it.wire) }
            append("END:", type, "\r\n")
        }
    }
    fun fields(name: String) = properties.filter { it.name == name }
    fun one(name: String): String? {
        val values = fields(name)
        require(values.size <= 1)
        return values.firstOrNull()?.value
    }

    fun uid(): String? {
        val raw = one("UID")?.trim() ?: return null
        val id = if (raw.startsWith("urn:uuid:", true)) raw.substring(9) else raw
        require(id.isNotBlank() && id.length <= 1024)
        return id
    }

    fun stableId(): String {
        val hash = MessageDigest.getInstance("SHA-256").digest(wire.toByteArray())
        val buffer = ByteBuffer.wrap(hash)
        return UUID(buffer.long, buffer.long).toString()
    }
}

internal class FileProperty(val raw: String) {
    val name: String
    val value: String
    var zone: String? = null
        private set

    init {
        var quoted = false
        var start = 0
        var property = ""
        for (i in raw.indices) {
            val char = raw[i]
            if (char == '"') quoted = !quoted
            if (quoted || char != ':' && char != ';') continue
            val token = raw.substring(start, i)
            if (start == 0) {
                require(token.isNotEmpty() && token.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' || it == '.' })
                property = token.substringAfterLast('.').uppercase()
                require(property.isNotEmpty())
            } else {
                val param = token.substringBefore('=').trim().uppercase()
                require('=' in token && param.isNotEmpty())
                if (param == "TZID") {
                    val id = token.substringAfter('=').removeSurrounding("\"")
                    require(zone == null && id.isNotBlank() && id.length <= 1024)
                    zone = id
                }
            }
            start = i + 1
            if (char == ':') break
        }
        require(start > 0 && raw[start - 1] == ':')
        name = property
        value = raw.substring(start)
    }
}

internal fun readInvitationFile(source: String): FileBlock {
    require(source.length in 1..262144)
    return readFile(DavKind.Event, source, true).single()
}

private fun readFile(kind: DavKind, source: String, scheduling: Boolean = false): List<FileBlock> {
    require(kind != DavKind.Task)
    val root = if (kind == DavKind.Contact) "VCARD" else "VCALENDAR"
    val result = mutableListOf<FileBlock>()
    val stack = mutableListOf<FileBlock>()
    val text = source.removePrefix("\uFEFF").replace("\r\n", "\n")
    require(text.none { it.isISOControl() && it != '\n' && it != '\t' })
    require(text.count { it == '\n' } <= 32768)
    var components = 0
    for (line in unfoldDav(text)) {
        if (line.isEmpty()) continue
        val field = FileProperty(line)
        val current = stack.lastOrNull()
        if (root == "VCALENDAR") require('.' !in line.substringBefore(':').substringBefore(';'))
        when (field.name) {
            "BEGIN" -> {
                require(line.startsWith("BEGIN:", true) && stack.size < 4 && ++components <= 8192)
                val type = field.value.uppercase()
                val valid = when (current?.type) {
                    null -> type == root
                    "VCALENDAR" -> type in setOf("VEVENT", "VTODO", "VJOURNAL", "VFREEBUSY", "VTIMEZONE", "VAVAILABILITY")
                    "VEVENT", "VTODO" -> type == "VALARM"
                    "VTIMEZONE" -> type == "STANDARD" || type == "DAYLIGHT"
                    "VAVAILABILITY" -> type == "AVAILABLE"
                    else -> false
                }
                require(valid)
                val block = FileBlock(type)
                if (current == null) result.add(block) else current.children.add(block)
                stack.add(block)
            }
            "END" -> {
                require(current != null && line.equals("END:" + current.type, true))
                stack.removeAt(stack.lastIndex)
            }
            else -> requireNotNull(current).properties.add(field)
        }
    }
    require(stack.isEmpty() && result.isNotEmpty())
    if (kind == DavKind.Event) {
        require(result.size == 1 && result.first().one("VERSION") == "2.0")
        require(result.first().fields("METHOD").size <= if (scheduling) 1 else 0)
    }
    return result
}
