package org.schwier.leoposta

internal fun orderedMail(letters: List<Letter>, query: String, oldest: Boolean): List<Letter> =
    letters.filter { matchesMail(it.from, it.subject, query) }.sortedBy { it.date }.let { if (oldest) it else it.reversed() }

internal class MailFrame(
    private val letters: List<Letter>,
    private val query: String,
    private val server: String,
    private val oldest: Boolean
) {
    val rows = orderedMail(letters, query, oldest)

    fun current(letters: List<Letter>, query: String, server: String, oldest: Boolean): Boolean =
        this.letters === letters && this.query == query && this.server == server && this.oldest == oldest

    fun visible(letters: List<Letter>, query: String, server: String, oldest: Boolean): List<Letter> =
        if (current(letters, query, server, oldest)) rows else orderedMail(letters, query, oldest)
}

internal fun mailNeighbour(rows: List<Letter>, current: Long?, delta: Int): Letter? {
    if (rows.isEmpty()) return null
    require(delta == 1 || delta == -1)
    if (current == null) return if (delta > 0) rows.first() else rows.last()
    val index = rows.indexOfFirst { it.uid == current }
    if (index < 0) return null
    return rows[(index + delta + rows.size) % rows.size]
}

internal data class KeyRange(val anchor: Long, val cursor: Long, val ids: Set<Long>) {
    override fun toString() = "KeyRange(redacted)"
}

internal fun extendSelection(rows: List<Letter>, prior: KeyRange?, current: Long?, delta: Int): KeyRange? {
    if (rows.isEmpty()) return null
    require(delta == 1 || delta == -1)
    val from = prior?.anchor ?: current ?: mailNeighbour(rows, null, delta)?.uid ?: return null
    val anchor = rows.indexOfFirst { it.uid == from }
    if (anchor < 0) return null
    val cursor = if (prior == null) anchor else rows.indexOfFirst { it.uid == prior.cursor }
    if (cursor < 0) return null
    fun ids(end: Int) = rows.subList(minOf(anchor, end), maxOf(anchor, end) + 1).mapTo(mutableSetOf()) { it.uid }
    if (prior != null && prior.ids != ids(cursor)) return null
    val end = if (prior == null && current == null) anchor else (cursor + delta).coerceIn(rows.indices)
    return KeyRange(from, rows[end].uid, ids(end))
}

internal fun selectedChange(key: MailShortcut, selection: Set<Long>, rows: List<Letter>): InboxChange? {
    if (selection.isEmpty()) return null
    val chosen = rows.filter { it.uid in selection }
    if (chosen.size != selection.size) return null
    return when (key) {
        MailShortcut.Star -> if (chosen.any { !it.starred }) InboxChange.Star else InboxChange.Unstar
        MailShortcut.Read -> if (chosen.any { !it.read }) InboxChange.Read else InboxChange.Unread
        MailShortcut.Archive -> InboxChange.Archive
        MailShortcut.Move -> InboxChange.Move
        else -> null
    }
}

internal enum class MailAction(val title: String) {
    Write("Schreiben"), Refresh("Aktualisieren"), Folders("Konten und Ordner"), Sort("Datumsreihenfolge wechseln"),
    Preferences("Einstellungen"), Shortcuts("Tastenkürzel")
}

internal sealed class MailChoice {
    data class Action(val option: MailAction) : MailChoice()
    data class Folder(val name: String) : MailChoice() {
        override fun toString() = "Folder(redacted)"
    }
    data class Message(val letter: Letter) : MailChoice()
}

internal fun paletteIndex(items: List<MailChoice>, manual: MailChoice?, loading: Boolean): Int {
    if (manual != null) return items.indexOf(manual)
    if (items.isEmpty() || (loading && items.first() is MailChoice.Message)) return -1
    return 0
}

internal fun paletteStep(items: List<MailChoice>, current: Int, delta: Int): MailChoice? {
    if (items.isEmpty()) return null
    require(delta == 1 || delta == -1)
    if (current !in items.indices) return if (delta > 0) items.first() else items.last()
    return items[(current + delta + items.size) % items.size]
}

internal fun mailCommands(search: String, folders: List<String>, rows: List<Letter>): List<MailChoice> {
    val term = search.trim()
    return buildList {
        MailAction.entries.filter { it.title.contains(term, true) }.mapTo(this) { MailChoice.Action(it) }
        folders.distinct().filter { it.contains(term, true) }.mapTo(this) { MailChoice.Folder(it) }
        commandLetters(rows, term).mapTo(this) { MailChoice.Message(it) }
    }
}
