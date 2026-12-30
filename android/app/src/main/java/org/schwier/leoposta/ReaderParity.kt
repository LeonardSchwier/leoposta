package org.schwier.leoposta

import org.jsoup.Jsoup

internal class RelatedPreview {
    private var pending: Pair<Int, String>? = null

    fun set(generation: Int, folder: String) {
        pending = generation to folder
    }

    fun clear() { pending = null }

    fun take(generation: Int, folder: String): Boolean {
        val saved = pending ?: return false
        clear()
        return saved.first == generation && saved.second == folder
    }
}

internal data class ReaderItem(val folder: String, val letter: Letter)

private val threadToken = Regex("""<[A-Za-z0-9._+%=-]{1,250}@[A-Za-z0-9.-]{1,250}>""")

internal fun readerIds(header: String): List<String> {
    val unfolded = header.take(8192).replace(Regex("""\r?\n[ \t]+"""), " ")
    if (unfolded.any { it.isISOControl() }) return emptyList()
    return threadToken.findAll(unfolded).map { it.value }.take(30).distinct().toList()
}

internal fun readerConversation(current: ReaderItem, rows: List<ReaderItem>): List<ReaderItem> {
    val ids = (readerIds(current.letter.messageId) + readerIds(current.letter.references)).toMutableSet()
    if (ids.isEmpty()) return listOf(current)
    val result = mutableListOf(current)
    val visited = mutableSetOf(current.folder to current.letter.uid)
    val pending = rows.filter { visited.add(it.folder to it.letter.uid) }
        .map { it to (readerIds(it.letter.messageId) + readerIds(it.letter.references)) }.toMutableList()
    while (result.size < 30) {
        val index = pending.indexOfFirst { (_, refs) -> refs.any(ids::contains) }
        if (index < 0) break
        val (item, refs) = pending.removeAt(index)
        val messageId = readerIds(item.letter.messageId).firstOrNull()
        if (messageId != null && result.any { it.letter.messageId == messageId }) continue
        result += item
        ids.addAll(refs)
    }
    return result.sortedBy { it.letter.date }
}

internal fun readerRoute(headers: String): List<String> =
    headers.take(65536).replace("\r\n", "\n").substringBefore("\n\n")
        .replace(Regex("\n[ \t]+"), " ").lineSequence()
        .filter { it.startsWith("Received:", true) }
        .map { it.substringAfter(':').trim().take(1024).replace(bidi, "").filterNot(Char::isISOControl) }
        .filter(String::isNotBlank).take(40).toList().asReversed()

internal fun readerInline(html: String, ids: Map<String, Int>): List<Int> {
    if (html.length > 512 * 1024 || ids.isEmpty()) return emptyList()
    val body = Jsoup.parse(html).body()
    return body.select("img[src]").asSequence().filter { it.closest("[hidden], form, template, svg, picture") == null }
        .map { it.attr("src") }.filter { it.startsWith("cid:", true) }
        .mapNotNull { ids[it.drop(4)] }.distinct().take(12).toList()
}

internal enum class ReaderFormat { Image, Pdf }

internal fun readerFormat(bytes: ByteArray): ReaderFormat? {
    fun begins(text: String, start: Int = 0) =
        bytes.size >= start + text.length && text.indices.all { bytes[start + it].toInt() and 255 == text[it].code }
    return when {
        begins("%PDF-") -> ReaderFormat.Pdf
        begins("\u00ff\u00d8\u00ff") || begins("\u0089PNG\r\n\u001a\n") ||
            begins("GIF89a") || begins("GIF87a") || (begins("RIFF") && begins("WEBP", 8)) -> ReaderFormat.Image
        else -> null
    }
}

internal fun readerSample(width: Int, height: Int): Int? {
    if (width !in 1..16384 || height !in 1..16384 || width.toLong() * height > 48_000_000L) return null
    var sample = 1
    while (maxOf(width, height) / sample > 1280) sample *= 2
    return sample
}
