package org.schwier.leoposta

import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode

internal object RichText {
    val colours = mapOf("Blau" to "#155DB6", "Rot" to "#B3261E", "Grün" to "#146C43",
        "Violett" to "#7241A7", "Grau" to "#505864")
    val sizes = mapOf("Klein" to 2, "Normal" to 3, "Groß" to 5, "Sehr groß" to 6)
    private val escaped = Regex("""\\([\\`*~\[\]#|>\-])""")
    private val inline = Regex(
        escaped.pattern + """|`([^`\r\n]{1,2048})`|\*\*([^*\r\n]{1,2048})\*\*|\*([^*\r\n]{1,2048})\*|~~([^~\r\n]{1,2048})~~""" +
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
        for ((i, c) in text.withIndex()) {
            val marker = c in special && (c != '-' || text.getOrNull(i + 1) == ' ')
            if (marker || (c == '>' && (isEmpty() || last() == '\n'))) append('\\')
            append(c)
        }
    }

    private fun StringBuilder.formatLine(text: String, depth: Int = 0, plain: Boolean = false) {
        fun write(value: String) { append(if (plain) value else escape(value)) }
        if (text.length > 8192 || depth >= 6) {
            write(text)
            return
        }
        var offset = 0
        for (match in inline.findAll(text)) {
            write(text.substring(offset, match.range.first))
            val values = match.groupValues
            fun style(tag: String, index: Int, attributes: String = "") {
                if (!plain) append("<$tag$attributes>")
                formatLine(values[index], depth + 1, plain)
                if (!plain) append("</$tag>")
            }
            when {
                values[1].isNotEmpty() -> write(values[1])
                values[2].isNotEmpty() -> if (plain) append(values[2])
                    else append("<code>").append(escape(values[2])).append("</code>")
                values[3].isNotEmpty() -> style("strong", 3)
                values[4].isNotEmpty() -> style("em", 4)
                values[5].isNotEmpty() -> style("del", 5)
                values[6].isNotEmpty() -> style("u", 6)
                values[7] in colours.values -> style("font", 8, " color=\"${values[7]}\"")
                values[9].toIntOrNull() in sizes.values -> style("font", 10, " size=\"${values[9]}\"")
                values[12].isNotEmpty() && link(values[11], values[12]) != null -> {
                    if (plain) append(values[11]).append(" <").append(values[12]).append('>')
                    else append("<a href=\"").append(escape(values[12])).append("\">")
                        .append(escape(values[11])).append("</a>")
                }
                else -> write(match.value)
            }
            offset = match.range.last + 1
        }
        write(text.substring(offset))
    }

    private fun tableRow(line: String): List<String>? {
        if (line.length !in 3..8192 || !line.startsWith('|') || !line.endsWith('|')) return null
        return line.drop(1).dropLast(1).split('|').takeIf { it.size <= 20 }?.map { it.trim() }
    }

    private fun quoteDepth(line: String): Int {
        var index = 0
        while (index < line.length && line[index] == '>') {
            if (++index > 8) return 0
        }
        return if (index == line.length || line[index] == ' ') index else 0
    }

    private fun innerLine(line: String, depth: Int) = if (depth == 0) line else line.drop(depth + 1)

    fun plain(body: String): String {
        if (!body.startsWith('>') && !body.contains("\n>")) return body
        val quoted = body.lineSequence().joinToString("\n") { line ->
            val depth = quoteDepth(line)
            if (depth == 0) line else buildString {
                append(line.take(depth + 1))
                formatLine(innerLine(line, depth), plain = true)
            }
        }
        val suffix = quoted.indexOf(" schrieb:\n>")
        if (suffix < 0) return quoted
        val author = quoted.lastIndexOf('\n', suffix) + 1
        if (quoted[author] == '>') return quoted
        val signature = quoted.lastIndexOf("\n\n-- \n", author)
        val start = if (signature < 0) author else signature
        val intro = quoted.substring(start, suffix)
        return quoted.replaceRange(start, suffix, escaped.replace(intro) { it.groupValues[1] })
    }

    fun html(body: String): String = buildString {
        val lines = body.lineSequence().iterator()
        var line = lines.nextOrNull()
        var list = false
        var depth = 0
        while (line != null) {
            val nextDepth = quoteDepth(line)
            val current = innerLine(line, nextDepth)
            line = lines.nextOrNull()
            val bullet = current.startsWith("- ")
            if (list && (!bullet || depth != nextDepth)) {
                append("</ul>")
                list = false
            }
            if (depth > nextDepth) repeat(depth - nextDepth) { append("</blockquote>") }
            if (depth < nextDepth) repeat(nextDepth - depth) { append("<blockquote>") }
            depth = nextDepth
            if (!list && bullet) append("<ul>")
            list = bullet
            val columns = tableRow(current)
            val divider = if (columns == null || line == null || quoteDepth(line) != depth) null
                else tableRow(innerLine(line, depth))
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
                        if (quoteDepth(line) != depth) break
                        val row = tableRow(innerLine(line, depth)) ?: break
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
        repeat(depth) { append("</blockquote>") }
    }

    private fun <T> Iterator<T>.nextOrNull(): T? = if (hasNext()) next() else null

    fun unformat(source: String): String {
        val doc = Jsoup.parseBodyFragment(html(source)).body()
        doc.select("br").forEach { it.replaceWith(TextNode("\n")) }
        doc.select("h2,li,tr").forEach { it.after(TextNode("\n")) }
        doc.select("td,th").forEach { it.after(TextNode("\t")) }
        return doc.wholeText().removeSuffix("\n")
    }

    private fun indent(source: String) = source.lineSequence().map { it.trim() }.filter { it.isNotEmpty() }
        .joinToString("\n") { line ->
            val depth = quoteDepth(line)
            require(depth < 8)
            if (depth == 0) "> $line" else ">$line"
        }

    fun pasteHtml(source: String) = convertHtml(source, false)

    fun quoteHtml(source: String) = indent(convertHtml(source, true))

    private fun convertHtml(source: String, quote: Boolean): String {
        require(source.length <= 128 * 1024)
        val root = Jsoup.parseBodyFragment(source).body()
        var remaining = 4096
        root.traverse { _, depth -> require(depth <= 32 && --remaining >= 0) }
        root.select("img,style,script,link,meta,svg,iframe,object,form,template,video,audio,[hidden]").remove()
        if (quote) {
            root.select("button,textarea,noscript,canvas,math,title,[aria-hidden=true]").remove()
            for (element in root.select("[style]")) {
                val style = element.attr("style").filterNot(Char::isWhitespace).lowercase()
                if ("display:none" in style || "visibility:hidden" in style) element.remove()
            }
            require(root.select("pre,table table").isEmpty())
        }
        fun convert(node: Node): String {
            if (node is TextNode) return literal(node.wholeText.replace(Regex("\\s+"), " "))
            if (node !is Element) return ""
            val tag = node.normalName()
            if (tag == "code") {
                val content = node.wholeText()
                val singleLine = content.length in 1..2048 && content.none { it == '`' || it == '\r' || it == '\n' }
                if (singleLine) return "`$content`"
                require(!quote)
                return literal(content)
            }
            if (tag == "table") {
                val rows = node.select("tr").map { row ->
                    row.children().filter { it.normalName() in setOf("th", "td") }.map {
                        convert(it).replace('\n', ' ').replace('|', ' ').trim()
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
            val text = node.childNodes().joinToString("") { convert(it) }
            return when (tag) {
                "b", "strong" -> "**$text**"
                "i", "em" -> "*$text*"
                "u" -> "[u]$text[/u]"
                "del", "s", "strike" -> "~~$text~~"
                "br" -> "\n"
                "blockquote" -> if (quote) "\n" + indent(text) + "\n" else text
                "p", "div", "ul", "ol", "pre" -> "\n$text\n"
                "li" -> "\n- ${text.trim()}\n"
                "h1", "h2", "h3" -> "\n# $text\n"
                "a" -> link(node.text(), node.attr("href")) ?: text
                else -> text
            }
        }
        return convert(root).trim().replace(Regex("\n{3,}"), "\n\n")
    }
}
