package org.schwier.leoposta

import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode

internal object RichText {
    val colours = mapOf("Blau" to "#155DB6", "Rot" to "#B3261E", "Grün" to "#146C43",
        "Violett" to "#7241A7", "Grau" to "#505864")
    val sizes = mapOf("Klein" to 2, "Normal" to 3, "Groß" to 5, "Sehr groß" to 6)
    private val inline = Regex(
        """\\([\\`*~\[\]#|\-])|`([^`\r\n]{1,2048})`|\*\*([^*\r\n]{1,2048})\*\*|\*([^*\r\n]{1,2048})\*|~~([^~\r\n]{1,2048})~~""" +
        """|\[u](.{1,2048}?)\[/u]|\[color=(#[A-F0-9]{6})](.{1,2048}?)\[/color]|\[size=([2356])](.{1,2048}?)\[/size]""" +
        """|\[([^\[\]\r\n]{1,2048})]\((https://[^\s()]{1,2048})\)""")
    private val special = setOf('\\', '`', '*', '~', '[', ']', '#', '|', '-')

    private fun escape(text: String) = text.replace("&", "&amp;").replace("<", "&lt;")
        .replace(">", "&gt;").replace("\"", "&quot;")

    fun link(label: String, raw: String): String? {
        val url = readerLink(raw.trim())?.url ?: return null
        if ('(' in url || ')' in url || !url.startsWith("https://")) return null
        val title = label.trim().ifBlank { url }
        if (title.length > 2048 || title.any { it.isISOControl() || it == '[' || it == ']' || it == '\\' }) return null
        return "[$title]($url)"
    }

    fun literal(text: String): String = buildString {
        for (c in text) {
            if (c in special) append('\\')
            append(c)
        }
    }

    private fun StringBuilder.formatLine(text: String, depth: Int = 0) {
        if (text.length > 8192 || depth >= 6) {
            append(escape(text))
            return
        }
        var offset = 0
        for (match in inline.findAll(text)) {
            append(escape(text.substring(offset, match.range.first)))
            val values = match.groupValues
            fun style(tag: String, index: Int, attributes: String = "") {
                append("<$tag$attributes>")
                formatLine(values[index], depth + 1)
                append("</$tag>")
            }
            when {
                values[1].isNotEmpty() -> append(escape(values[1]))
                values[2].isNotEmpty() -> append("<code>").append(escape(values[2])).append("</code>")
                values[3].isNotEmpty() -> style("strong", 3)
                values[4].isNotEmpty() -> style("em", 4)
                values[5].isNotEmpty() -> style("del", 5)
                values[6].isNotEmpty() -> style("u", 6)
                values[7] in colours.values -> style("font", 8, " color=\"${values[7]}\"")
                values[9].toIntOrNull() in sizes.values -> style("font", 10, " size=\"${values[9]}\"")
                values[12].isNotEmpty() && link(values[11], values[12]) != null ->
                    append("<a href=\"").append(escape(values[12])).append("\">")
                        .append(escape(values[11])).append("</a>")
                else -> append(escape(match.value))
            }
            offset = match.range.last + 1
        }
        append(escape(text.substring(offset)))
    }

    private fun tableRow(line: String): List<String>? {
        if (line.length !in 3..8192 || !line.startsWith('|') || !line.endsWith('|')) return null
        return line.drop(1).dropLast(1).split('|').takeIf { it.size <= 20 }?.map { it.trim() }
    }

    fun html(body: String): String = buildString {
        val lines = body.lineSequence().iterator()
        var line = lines.nextOrNull()
        var list = false
        while (line != null) {
            val current = line
            line = lines.nextOrNull()
            val bullet = current.startsWith("- ")
            if (list && !bullet) append("</ul>")
            if (!list && bullet) append("<ul>")
            list = bullet
            val columns = tableRow(current)
            val divider = if (columns == null) null else line?.let(::tableRow)
            when {
                columns != null && divider != null && columns.size == divider.size &&
                    divider.all { it == "---" } -> {
                    append("<table><tr>")
                    for (cell in columns) {
                        append("<th>")
                        formatLine(cell)
                        append("</th>")
                    }
                    append("</tr>")
                    line = lines.nextOrNull()
                    while (line != null) {
                        val row = tableRow(line) ?: break
                        if (row.size != columns.size) break
                        append("<tr>")
                        for (cell in row) {
                            append("<td>")
                            formatLine(cell)
                            append("</td>")
                        }
                        append("</tr>")
                        line = lines.nextOrNull()
                    }
                    append("</table>")
                }
                bullet -> {
                    append("<li>")
                    formatLine(current.drop(2))
                    append("</li>")
                }
                current.startsWith("# ") -> {
                    append("<h2>")
                    formatLine(current.drop(2))
                    append("</h2>")
                }
                else -> {
                    formatLine(current)
                    append("<br>")
                }
            }
        }
        if (list) append("</ul>")
    }

    private fun <T> Iterator<T>.nextOrNull(): T? = if (hasNext()) next() else null

    fun unformat(source: String): String {
        val doc = Jsoup.parseBodyFragment(html(source)).body()
        doc.select("br").forEach { it.replaceWith(TextNode("\n")) }
        doc.select("h2,li,tr").forEach { it.after(TextNode("\n")) }
        doc.select("td,th").forEach { it.after(TextNode("\t")) }
        return doc.wholeText().removeSuffix("\n")
    }

    fun pasteHtml(source: String): String {
        require(source.length <= 128 * 1024)
        val root = Jsoup.parseBodyFragment(source).body()
        root.select("img,style,script,link,meta,svg,iframe,object,form,template,video,audio,[hidden]").remove()
        var remaining = 4096
        fun convert(node: Node, depth: Int): String {
            require(depth <= 32 && --remaining >= 0)
            if (node is TextNode) return literal(node.wholeText.replace(Regex("\\s+"), " "))
            if (node !is Element) return ""
            val tag = node.normalName()
            if (tag == "table") {
                val rows = node.select("tr").map { row ->
                    row.children().filter { it.normalName() in setOf("th", "td") }.map {
                        convert(it, depth + 1).replace('\n', ' ').replace('|', ' ').trim()
                    }
                }
                val width = rows.maxOfOrNull { it.size } ?: return ""
                require(width in 1..20)
                return buildString {
                    append('\n')
                    for ((i, cells) in rows.withIndex()) {
                        append("|")
                        repeat(width) { append(cells.getOrNull(it).orEmpty()).append('|') }
                        append('\n')
                        if (i == 0) append("|").append("---|".repeat(width)).append('\n')
                    }
                }
            }
            val text = node.childNodes().joinToString("") { convert(it, depth + 1) }
            return when (tag) {
                "b", "strong" -> "**$text**"
                "i", "em" -> "*$text*"
                "u" -> "[u]$text[/u]"
                "del", "s", "strike" -> "~~$text~~"
                "code" -> "`$text`"
                "br" -> "\n"
                "p", "div", "ul", "ol", "pre" -> "\n$text\n"
                "li" -> "\n- ${text.trim()}\n"
                "h1", "h2", "h3" -> "\n# $text\n"
                "a" -> link(node.text(), node.attr("href")) ?: text
                else -> text
            }
        }
        return convert(root, 0).trim().replace(Regex("\n{3,}"), "\n\n")
    }
}
