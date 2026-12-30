package org.schwier.leoposta

import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode
import java.net.URI
import java.util.ArrayDeque
import javax.mail.internet.InternetAddress

internal class ReaderLink(val host: String, val url: String)
internal data class ReaderRun(
    val text: String,
    val link: ReaderLink? = null,
    val bold: Boolean = false,
    val italic: Boolean = false,
    val mono: Boolean = false,
    val quote: Boolean = false,
    val underline: Boolean = false
) {
    override fun toString() = "ReaderRun(redacted)"
}

internal class ReaderContent(val runs: List<ReaderRun>, val blocked: Boolean, val limited: Boolean)

private const val DISPLAY_LIMIT = 256 * 1024
private const val HTML_LIMIT = 512 * 1024
private val blockedTags = setOf("script", "style", "iframe", "frame", "object", "embed", "svg", "math", "canvas",
    "form", "button", "input", "select", "textarea", "template", "img", "audio", "video", "source", "picture",
    "link", "meta", "base", "noscript", "applet")
private val breaks = setOf("p", "div", "section", "article", "pre", "blockquote", "li", "tr", "ul", "ol",
    "h1", "h2", "h3", "h4", "h5", "h6", "hr", "br")
internal val bidi = Regex("[\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]")
private val whitespace = Regex("\\s+")

internal fun readerLink(value: String): ReaderLink? {
    if (value.length !in 1..2048 || value.any { it.code !in 33..126 } || '\\' in value) return null
    if (Regex("(?i)%(?:0[0-9a-f]|1[0-9a-f]|7f|5c)").containsMatchIn(value)) return null
    val uri = runCatching { URI.create(value) }.getOrNull() ?: return null
    if (!uri.scheme.equals("https", true) || uri.rawUserInfo != null || uri.port !in listOf(-1, 443)) return null
    val host = uri.host?.lowercase() ?: return null
    if (host.substringAfterLast('.') in setOf("localhost", "local", "internal", "home", "lan")) return null
    if (host.length > 253 || '.' !in host || host.endsWith('.') || host.all { it.isDigit() || it == '.' }) return null
    if (host.split('.').any { it.isBlank() || it.length > 63 }) return null
    if (uri.rawAuthority.lowercase() !in listOf(host, "$host:443")) return null
    return ReaderLink(host, uri.toASCIIString())
}

private val plainUrl = Regex("""(?i)(?<![\w@])https://[^\s<>"']+""")

private fun plainRuns(text: String): List<ReaderRun> {
    val runs = mutableListOf<ReaderRun>()
    var offset = 0
    for (match in plainUrl.findAll(text)) {
        if (runs.size >= 512) break
        val candidate = match.value.trimEnd('.', ',', ';', '!', ')', ']', '}')
        val link = readerLink(candidate) ?: continue
        if (match.range.first > offset) runs.add(ReaderRun(text.substring(offset, match.range.first)))
        runs.add(ReaderRun(candidate, link))
        offset = match.range.first + candidate.length
    }
    if (offset < text.length || runs.isEmpty()) runs.add(ReaderRun(text.drop(offset)))
    return runs
}

private data class Visit(val node: Node, val format: ReaderRun, val depth: Int, val closing: Boolean = false)

internal fun readerContent(html: String, plain: String): ReaderContent {
    fun fallback(limited: Boolean): ReaderContent {
        val text = plain.take(DISPLAY_LIMIT).replace(bidi, "")
        val runs = if (html.isBlank() && !bidi.containsMatchIn(plain)) plainRuns(text) else listOf(ReaderRun(text))
        return ReaderContent(runs, html.isNotBlank(), limited || plain.length > DISPLAY_LIMIT)
    }
    if (html.isBlank() || html.length > HTML_LIMIT) return fallback(html.length > HTML_LIMIT)
    val body = runCatching { Jsoup.parse(html).body() }.getOrNull() ?: return fallback(true)
    val stack = ArrayDeque<Visit>()
    val runs = mutableListOf<ReaderRun>()
    var blocked = false
    var chars = 0
    var nodes = 0
    fun append(text: String, format: ReaderRun) {
        if (text.isEmpty()) return
        chars += text.length
        runs.add(format.copy(text = text.replace(bidi, "")))
    }
    fun newline() {
        if (runs.lastOrNull()?.text?.endsWith('\n') == false) append("\n", ReaderRun(""))
    }
    stack.push(Visit(body, ReaderRun(""), 0))
    while (stack.isNotEmpty()) {
        val (node, style, depth, closing) = stack.pop().let { visit ->
            if (++nodes > 24000 || visit.depth > 64 || chars > DISPLAY_LIMIT || runs.size > 4096) return fallback(true)
            visit
        }
        if (node is TextNode) {
            val text = if (style.mono) node.wholeText else node.wholeText.replace(whitespace, " ")
            append(text, style)
            continue
        }
        if (node !is Element) continue
        val tag = node.normalName()
        if (tag in breaks) newline()
        if (closing) continue
        if (tag in blockedTags || node.hasAttr("hidden")) {
            blocked = true
            continue
        }
        if (node.hasAttr("style") || node.hasAttr("background") || node.hasAttr("src")) blocked = true
        if (tag == "li") append("• ", style)
        if (tag == "td" || tag == "th") append("  ", style)
        val next = when (tag) {
            "a" -> {
                val link = readerLink(node.attr("href"))
                if (link == null) blocked = true
                style.copy(link = link)
            }
            "strong", "b", "h1", "h2", "h3", "h4", "h5", "h6" -> style.copy(bold = true)
            "i", "em" -> style.copy(italic = true)
            "pre", "code", "kbd" -> style.copy(mono = true)
            "blockquote" -> style.copy(quote = true)
            "u" -> style.copy(underline = true)
            else -> style
        }
        if (node.childNodeSize() + stack.size > 12000) return fallback(true)
        if (tag in breaks) stack.push(Visit(node, style, depth, true))
        for (index in node.childNodeSize() - 1 downTo 0) stack.push(Visit(node.childNode(index), next, depth + 1))
    }
    if (runs.none { it.text.isNotBlank() }) return fallback(false)
    return ReaderContent(runs, blocked, false)
}

private val failures = Regex("""\b(dkim|spf|dmarc|arc)\s*=\s*(fail|softfail|permerror|temperror|neutral|none)\b""",
    RegexOption.IGNORE_CASE)

internal fun readerHeaderSummary(headers: String): List<String> {
    val result = mutableListOf<String>()
    val lines = headers.take(65536).replace("\r\n", "\n").substringBefore("\n\n")
        .replace(Regex("\n[ \t]+"), " ").lineSequence().take(500)
    val addresses = mutableMapOf<String, String>()
    val warnings = linkedSetOf<String>()
    for (line in lines) {
        val name = line.substringBefore(':').lowercase()
        val value = line.substringAfter(':', "").trim().replace(bidi, "").filterNot { it.isISOControl() }
        when (name) {
            "authentication-results", "arc-authentication-results", "received-spf" -> {
                val results = if (name == "received-spf") "spf=$value" else value
                failures.findAll(results).forEach { warnings.add(it.value.uppercase()) }
            }
            "from", "reply-to", "sender", "to", "cc", "date" -> if (value.isNotEmpty()) {
                if (name == "from" && name in addresses) warnings.add("Mehrere From-Felder")
                addresses.putIfAbsent(name, value.take(512))
            }
        }
    }
    fun address(key: String) = addresses[key]?.let { runCatching { InternetAddress(it, true).address }.getOrNull() }
    if ("reply-to" in addresses && !address("from").equals(address("reply-to"), true)) {
        warnings.add("Reply-To weicht vom Absender ab")
    }
    if (warnings.isNotEmpty()) result.add("Warnung laut Nachrichtenkopf: " + warnings.take(8).joinToString(", "))
    for ((name, label) in mapOf("from" to "Von", "reply-to" to "Reply-To", "sender" to "Sender", "to" to "An",
        "cc" to "Cc", "date" to "Datum")) {
        addresses[name]?.let { result.add("$label: $it") }
    }
    return result
}
