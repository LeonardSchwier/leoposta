package org.schwier.leoposta

internal class OfflineDavEntry(
    val path: String,
    val title: String,
    val notes: String,
    val details: List<Pair<String, String>>,
    val change: OfflineChange?,
    val server: DavDocument?
) {
    fun matches(query: String): Boolean {
        fun String.includes() = contains(query, ignoreCase = true)
        return query.isEmpty() || title.includes() || notes.includes() ||
            details.any { it.second.includes() } ||
            (server != null && server.kind.fields.keys.any { key -> server.values(key).any { it.includes() } })
    }

    override fun toString() = "OfflineDavEntry(redacted)"
}

internal fun DavDocument.offlineDetails(book: OfflineDavBook): List<Pair<String, String>> = buildList {
    for ((key, label) in kind.fields) {
        if (key == book.titleKey || key == book.notesKey) continue
        for (value in values(key)) if (value.isNotBlank()) add(label to value)
    }
}

internal class OfflineDavListing(book: OfflineDavBook, copy: OfflineDavCopy) {
    private val byPath: Map<String, OfflineDavEntry>

    init {
        val changes = copy.changes.associateBy { it.path }
        val paths = changes.keys + copy.byPath.keys
        byPath = paths.associateWith { path ->
            val change = changes[path]
            val document = copy.byPath[path]?.document
            val conflict = change?.mark == OfflineMark.Conflict
            OfflineDavEntry(
                path,
                change?.title ?: change?.baseTitle ?: checkNotNull(document).field(book.titleKey),
                change?.notes ?: change?.baseNotes ?: checkNotNull(document).field(book.notesKey),
                if (conflict || document == null) emptyList() else document.offlineDetails(book),
                change, document.takeIf { conflict }
            )
        }
    }

    fun find(path: String) = byPath[path]

    fun search(query: String): List<OfflineDavEntry> {
        val text = query.trim()
        return byPath.values.filter { it.matches(text) }
    }

    override fun toString() = "OfflineDavListing(redacted)"
}
