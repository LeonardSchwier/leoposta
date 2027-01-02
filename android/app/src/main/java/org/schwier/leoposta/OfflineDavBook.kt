package org.schwier.leoposta

import java.util.UUID

internal enum class OfflineMark { Ready, Verify, Conflict }

internal class OfflineChange(
    val path: String,
    val uid: String,
    val etag: String,
    val baseTitle: String,
    val baseNotes: String,
    val title: String?,
    val notes: String?,
    val mark: OfflineMark
) {
    fun withMark(next: OfflineMark) = OfflineChange(path, uid, etag, baseTitle, baseNotes, title, notes, next)

    override fun toString() = "OfflineChange(redacted)"
}

internal class OfflineDavCopy(
    val revision: UUID,
    val refreshedAt: Long,
    resources: List<DavResource>,
    changes: List<OfflineChange>
) {
    val resources = resources.toList()
    val changes = changes.toList()
    internal val byPath = this.resources.associateBy { it.href }
    private val uidCounts by lazy {
        this.resources.asSequence().flatMap { it.document.values("UID").asSequence() }.groupingBy { it }.eachCount()
    }

    internal fun unique(uid: String) = uidCounts[uid] == 1

    override fun toString() = "OfflineDavCopy(redacted)"
}

private val strongTag = Regex("\"[!#-~]{1,512}\"")
private val readableTag = Regex("(?:W/)?\"[!#-~\\x80-\\xFF]{0,512}\"")
private val language = Regex("[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*")
private val scheduling = setOf("METHOD", "ORGANIZER", "ATTENDEE", "RECURRENCE-ID")

private fun validUnicode(value: String): Boolean {
    var position = 0
    while (position < value.length) {
        val unit = value[position++]
        if (unit.isHighSurrogate()) {
            if (position == value.length || !value[position++].isLowSurrogate()) return false
        } else if (unit.isLowSurrogate()) return false
    }
    return true
}

private fun validText(text: String, notes: Boolean): Boolean {
    if (notes) {
        if (text.length > 8192) return false
    } else if (text.length > 256 || text.isBlank()) return false
    return validUnicode(text) && text.none { it.isISOControl() && !(notes && it == '\n') }
}

private fun validUid(uid: String) = uid.isNotBlank() && validUnicode(uid) && uid.none(Char::isISOControl)

private fun DavDocument.simpleText(name: String): Boolean {
    val lines = properties(name).take(2).toList()
    if (lines.isEmpty()) return true
    val line = lines.singleOrNull() ?: return false
    val end = contactSeparator(line)
    if (end < 0 || end != line.indexOf(':')) return false
    val parts = line.take(end).split(';')
    val seen = mutableSetOf<String>()
    for (param in parts.drop(1)) {
        val key = param.substringBefore('=').uppercase()
        val value = param.substringAfter('=', "")
        if (!seen.add(key)) return false
        when (key) {
            "VALUE" -> if (!value.equals("TEXT", true)) return false
            "LANGUAGE" -> if (value.length > 255 || !language.matches(value)) return false
            "CHARSET" -> if (kind != DavKind.Contact || !value.equals("UTF-8", true)) return false
            else -> return false
        }
    }
    return true
}

internal class OfflineDavBook(val url: String, val kind: DavKind) {
    val titleKey = if (kind == DavKind.Contact) "FN" else "SUMMARY"
    val notesKey = if (kind == DavKind.Contact) "NOTE" else "DESCRIPTION"

    init {
        require(Dav.endpoint(url).encodedPath.endsWith('/'))
    }

    private fun supported(copy: OfflineDavCopy, resource: DavResource): Boolean {
        val doc = resource.document
        if (doc.kind != kind || !doc.writable || doc.lines.any { key(it) in scheduling }) return false
        val uid = doc.values("UID").singleOrNull() ?: return false
        if (!validUid(uid) || !copy.unique(uid) || !doc.simpleText("UID")) return false
        return doc.simpleText(titleKey) && doc.simpleText(notesKey) &&
            validText(doc.field(titleKey), false) && validText(doc.field(notesKey), true)
    }

    private fun matchesBase(item: DavResource, change: OfflineChange): Boolean {
        val doc = item.document
        return item.etag == change.etag && doc.field("UID") == change.uid &&
            doc.field(titleKey) == change.baseTitle && doc.field(notesKey) == change.baseNotes
    }

    private fun validate(change: OfflineChange) {
        require(validUnicode(change.path) && Dav.child(url, change.path).toString() == change.path)
        require(validUid(change.uid) && strongTag.matches(change.etag))
        require(validText(change.baseTitle, false) && validText(change.baseNotes, true))
        require(change.title != null || change.notes != null)
        change.title?.let { require(it != change.baseTitle && validText(it, false)) }
        change.notes?.let { require(it != change.baseNotes && validText(it, true)) }
    }

    fun checked(copy: OfflineDavCopy): OfflineDavCopy {
        require(copy.revision.version() == 4 && copy.revision.variant() == 2 && copy.refreshedAt > 0)
        require(copy.resources.size <= 5000 && copy.byPath.size == copy.resources.size && copy.changes.size <= 100)
        for (item in copy.resources) {
            require(item.document.kind == kind && validUnicode(item.document.raw))
            require(Dav.child(url, item.href).toString() == item.href)
            require(item.etag.isEmpty() || readableTag.matches(item.etag))
        }
        val paths = mutableSetOf<String>()
        for (change in copy.changes) {
            require(paths.add(change.path))
            validate(change)
            if (change.mark != OfflineMark.Conflict) {
                val item = requireNotNull(copy.byPath[change.path])
                require(supported(copy, item) && matchesBase(item, change))
            }
        }
        return copy
    }

    fun refresh(old: OfflineDavCopy?, resources: List<DavResource>, at: Long): OfflineDavCopy {
        require(resources.size <= 5000 && at > 0)
        val rows = resources.map {
            require(validUnicode(it.href))
            DavResource(Dav.child(url, it.href).toString(), it.etag, it.document)
        }
        val fresh = checked(OfflineDavCopy(UUID.randomUUID(), at, rows, emptyList()))
        if (old == null) return fresh
        val existing = checked(old).changes
        if (existing.isEmpty()) return fresh
        val pending = existing.mapNotNull { change ->
            val item = fresh.byPath[change.path]
            val doc = item?.document
            if (doc == null || !doc.writable || !fresh.unique(change.uid) ||
                !doc.simpleText("UID") || doc.values("UID").singleOrNull() != change.uid) {
                return@mapNotNull change.withMark(OfflineMark.Conflict)
            }
            if (fields(change).all { (key, value) -> doc.simpleText(key) && doc.field(key) == value }) {
                return@mapNotNull null
            }
            val ready = change.mark != OfflineMark.Conflict && supported(fresh, item) && matchesBase(item, change)
            change.withMark(if (ready) OfflineMark.Ready else OfflineMark.Conflict)
        }
        return OfflineDavCopy(fresh.revision, at, rows, pending)
    }

    fun canEdit(copy: OfflineDavCopy, path: String): Boolean {
        val item = copy.byPath[path] ?: return false
        return strongTag.matches(item.etag) && copy.changes.none { it.path == path && it.mark != OfflineMark.Ready } &&
            supported(copy, item)
    }

    private fun update(copy: OfflineDavCopy, changes: List<OfflineChange>): OfflineDavCopy {
        require(changes.size <= 100)
        return OfflineDavCopy(UUID.randomUUID(), copy.refreshedAt, copy.resources, changes)
    }

    fun edit(copy: OfflineDavCopy, path: String, title: String, notes: String): OfflineDavCopy {
        require(validText(title, false) && validText(notes, true))
        require(canEdit(checked(copy), path))
        val row = copy.byPath.getValue(path)
        val doc = row.document
        val baseTitle = doc.field(titleKey)
        val baseNotes = doc.field(notesKey)
        val changes = copy.changes.filterNot { it.path == path }.toMutableList()
        if (title != baseTitle || notes != baseNotes) {
            changes.add(OfflineChange(path, doc.field("UID"), row.etag, baseTitle, baseNotes,
                title.takeIf { it != baseTitle }, notes.takeIf { it != baseNotes }, OfflineMark.Ready))
        }
        return update(copy, changes)
    }

    fun discard(copy: OfflineDavCopy, path: String): OfflineDavCopy {
        val changes = checked(copy).changes.filterNot { it.path == path }
        require(changes.size < copy.changes.size)
        return update(copy, changes)
    }

    fun verifying(copy: OfflineDavCopy, path: String): OfflineDavCopy {
        val target = requireNotNull(checked(copy).changes.singleOrNull { it.path == path })
        require(target.mark == OfflineMark.Ready)
        return update(copy, copy.changes.map { if (it === target) it.withMark(OfflineMark.Verify) else it })
    }

    fun fields(change: OfflineChange): Map<String, String> = buildMap {
        change.title?.let { put(titleKey, it) }
        change.notes?.let { put(notesKey, it) }
    }

    override fun toString() = "OfflineDavBook(redacted)"
}
