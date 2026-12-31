package org.schwier.leoposta

import java.io.ByteArrayOutputStream
import java.io.File
import java.util.Properties
import javax.mail.Multipart
import javax.mail.Session
import javax.mail.internet.MimeMessage
import org.json.JSONObject
import org.jsoup.Jsoup
import org.junit.Assert.*
import org.junit.Test

class FormattedReplyTest {
    private val contract = generateSequence(File(".").absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/formatted-reply.json") }.first { it.isFile }.readText().let(::JSONObject)
    private val original = contract.getJSONObject("original")
    private val answer = contract.getString("answer")
    private val quoteLines = contract.getJSONArray("quoteLines").let { rows -> List(rows.length()) { rows.getString(it) } }
    private val author = contract.getString("sender") + " <parent@example.test>"
    private val incoming = original.getString("html")
    private val plainReply = "\n\n$author schrieb:\n> " + original.getString("plain")
    private val markup = "> The **plan**, see [the document](https://example.test/plan):\n" +
        "> - Monday\n> - Tuesday\n>> Earlier mail"

    private fun alternatives(body: String): Pair<String, String> {
        val session = Session.getInstance(Properties())
        val message = MimeMessage(session)
        Mail.setBody(message, body, emptyList(), true)
        val out = ByteArrayOutputStream()
        message.writeTo(out)
        val mail = MimeMessage(session, out.toByteArray().inputStream())
        assertTrue(mail.isMimeType("multipart/alternative"))
        val parts = mail.content as Multipart
        assertEquals(2, parts.count)
        assertTrue(parts.getBodyPart(0).isMimeType("text/plain"))
        assertTrue(parts.getBodyPart(1).isMimeType("text/html"))
        return (parts.getBodyPart(0).content as String).replace("\r\n", "\n").trimEnd() to
            (parts.getBodyPart(1).content as String)
    }

    private fun verify(body: String) {
        assertEquals("compose.rich-quotes", contract.getString("id"))
        val (plain, html) = alternatives(body)
        assertTrue(plain.startsWith("$answer\n\n$author schrieb:\n"))
        assertEquals(quoteLines, plain.lines().filter { it.startsWith(">") && it.any(Char::isLetter) })
        assertFalse(plain.contains(original.getString("excluded")))
        assertFalse(plain.contains("**"))
        assertTrue(html.indexOf(answer) in 0 until html.indexOf("<blockquote>"))
        val doc = Jsoup.parseBodyFragment(html).body()
        val block = doc.select("body > blockquote").single()
        assertEquals(original.getString("bold"), block.select("strong").single().text())
        val link = block.select("a").single()
        assertEquals(original.getString("link"), link.text())
        assertEquals(original.getString("url"), link.attr("href"))
        assertEquals(listOf("Monday", "Tuesday"), block.select("ul > li").eachText())
        assertEquals(2, doc.select("blockquote").size)
        val nested = doc.select("body > blockquote > blockquote").single()
        assertSame(block, nested.parent())
        assertEquals(original.getString("nested"), nested.text())
        assertTrue(doc.select("img,style,script,svg,iframe,form,[style],[src]").isEmpty())
        assertFalse(html.contains(original.getString("excluded")))
    }

    @Test fun quotedLinesProduceBothMimeAlternatives() {
        verify("$answer\n\n$author schrieb:\n$markup")
    }

    @Test fun quoteBoundariesCloseListsAndKeepTheAnswerOutside() {
        val html = RichText.html("- outside\n> - inside\n>> - deeper\n> end\n- after")
        val doc = Jsoup.parseBodyFragment(html).body()
        assertEquals(listOf("outside", "after"), doc.select("body > ul > li").eachText())
        assertEquals("inside", doc.select("body > blockquote > ul > li").single().text())
        assertEquals("deeper", doc.select("blockquote > blockquote > ul > li").single().text())
        assertEquals(2, Regex("</blockquote>").findAll(html).count())
        assertTrue(doc.select("ul > blockquote").isEmpty())
    }

    @Test fun aQuotedTableCannotConsumeAnUnquotedRow() {
        val html = RichText.html("> |Day|Plan|\n> |---|---|\n> |Monday|Work|\n|Tuesday|Rest|")
        val root = Jsoup.parseBodyFragment(html).body()
        assertEquals(listOf("Day", "Plan"), root.select("blockquote th").eachText())
        assertEquals(listOf("Monday", "Work"), root.select("blockquote td").eachText())
        assertFalse(root.select("blockquote").text().contains("Tuesday"))
        assertTrue(root.text().contains("Tuesday"))
    }

    @Test fun literalInputAndQuotedLinksUseTheSameSafetyRules() {
        val literal = "> Stay literal\n>> **Keep the markers**"
        val result = RichText.html(RichText.literal(literal))
        assertFalse(result.contains("<blockquote>"))
        assertFalse(result.contains("<strong>"))
        assertTrue(Jsoup.parseBodyFragment(result).body().text().contains(">> **Keep the markers**"))
        val (plain, html) = alternatives("**Typed**\n> [Local](https://localhost/a)\n> [Web](https://example.test/?a=1&b=2)")
        assertTrue(plain.startsWith("**Typed**\n"))
        assertTrue(plain.contains("> Web <https://example.test/?a=1&b=2>"))
        assertEquals(1, Jsoup.parseBodyFragment(html).select("blockquote a").size)
        assertFalse(html.contains("href=\"https://localhost"))
    }

    private fun offer(html: String = incoming, plain: String = plainReply, sender: String = author, signature: String = "") =
        FormattedReply(plain, sender, signature, html)

    @Test fun explicitChoiceQuotesTheFormattedOriginalAboveTheEarlierThread() {
        val original = offer()
        val choice = requireNotNull(original.prepare())
        val result = requireNotNull(choice.choose(original, plainReply))
        assertTrue(result.startsWith("\n\n"))
        verify(answer + result)
        assertFalse(original.toString().contains(author))
        assertFalse(choice.toString().contains("plan"))
    }

    @Test fun aConversionDoesNotReplaceNewTextOrAReopenedDraft() {
        val first = offer()
        val current = requireNotNull(first.prepare())
        assertNull(current.choose(first, answer + plainReply))
        assertNull(current.choose(offer(), plainReply))
        assertNull(current.choose(null, plainReply))
        assertNull(current.choose(first, plainReply.dropLast(1)))
        assertFalse(first.matches("other"))
    }

    @Test fun hiddenAndActiveContentNeverEntersTheEditor() {
        val source = "<p>A <b>safe</b> quote</p><p hidden>private</p><div aria-hidden='true'>gone</div>" +
            "<span style='display: none'>invisible</span><style>body{display:none}</style>" +
            "<script>tracking</script><img alt='remote' src='https://example.test/remote'>" +
            "<a href='http://example.test/'>insecure</a><a href='https://localhost/a'>local</a>" +
            "<p>&lt;em&gt;literal&lt;/em&gt; **plain**</p>"
        val original = offer(source)
        val rendered = requireNotNull(original.prepare()?.choose(original, plainReply))
        val (text, html) = alternatives(answer + rendered)
        for (blocked in listOf("private", "gone", "invisible", "tracking", "remote", "display:none")) {
            assertFalse(rendered.contains(blocked))
            assertFalse(text.contains(blocked))
            assertFalse(html.contains(blocked))
        }
        val root = Jsoup.parseBodyFragment(html).body()
        assertTrue(root.select("a,img,script,style,[style],em").isEmpty())
        assertEquals(listOf("safe"), root.select("strong").eachText())
        assertTrue(root.text().contains("**plain**"))
        assertTrue(root.text().contains("<em>literal</em>"))
        assertTrue(text.contains("insecure"))
    }

    @Test fun unsafeOrOversizedSourcesKeepPlainReplyAvailable() {
        val cases = listOf("", " ", "<img src='https://example.test/test'>", "<script>gone()</script>",
            "<b>" + "x".repeat(128 * 1024) + "</b>",
            "<span>x</span>".repeat(4200), "<div>".repeat(34) + "deep" + "</div>".repeat(34),
            "<blockquote>".repeat(10) + "more" + "</blockquote>".repeat(10),
            "<p>-----BEGIN PGP MESSAGE-----</p>", "<p>-----BEGIN S/MIME SIGNED-----</p>")
        for (raw in cases) assertNull(offer(raw).prepare())
        assertNull(offer(plain = "-----BEGIN PGP MESSAGE-----").prepare())
        assertNull(offer(plain = "-----BEGIN S/MIME ENCRYPTED-----").prepare())
        assertNull(offer(sender = "Name\r\nOther").prepare())
        assertNull(offer(sender = "x".repeat(9000)).prepare())
    }

    @Test fun namesAndSignaturesDoNotBecomeActiveMarkup() {
        val source = offer(sender = "**Name** <parent@example.test>", signature = "[Site](https://example.test/privat)")
        val selected = requireNotNull(source.prepare()?.choose(source, plainReply))
        val html = RichText.html(selected)
        val root = Jsoup.parseBodyFragment(html).body()
        assertEquals(listOf("plan"), root.select("strong").eachText())
        assertEquals(listOf("the document"), root.select("a").eachText())
        assertTrue(root.text().contains("**Name**"))
        assertTrue(root.text().contains("[Site](https://example.test/privat)"))
    }

    private fun classified(type: String, parts: List<Pair<String, String>>): ParsedMail {
        val lines = mutableListOf("MIME-Version: 1.0", "Content-Type: multipart/$type; boundary=example", "")
        for ((contentType, body) in parts) {
            lines += listOf("--example", "Content-Type: $contentType", "Content-Disposition: inline", "", body)
        }
        lines += listOf("--example--", "")
        return Mail.parse(lines.joinToString("\r\n").byteInputStream())
    }

    private val alternatives = listOf("text/plain" to "body", "text/html" to incoming)

    @Test fun aSeparateInlineBodyIsNotAReplyAlternative() {
        for (parts in listOf(alternatives, alternatives.reversed())) {
            val parsed = classified("mixed", parts)
            assertEquals("body", parsed.text)
            assertTrue(parsed.html.contains("Monday"))
            assertTrue(parsed.quoteHtml.isEmpty())
        }
    }

    @Test fun onlyAnUnambiguousRepresentationCanBeSubstituted() {
        assertEquals(incoming, classified("alternative", alternatives).quoteHtml)
        assertEquals(incoming, classified("mixed", alternatives.takeLast(1)).quoteHtml)
        assertTrue(classified("alternative", alternatives + ("text/html" to "<p>Other</p>")).quoteHtml.isEmpty())
        assertTrue(classified("mixed", alternatives.takeLast(1) + ("text/html" to "<p>Other</p>")).quoteHtml.isEmpty())
        assertTrue(classified("signed", alternatives.takeLast(1)).quoteHtml.isEmpty())
        assertTrue(classified("alternative", alternatives.take(1)).quoteHtml.isEmpty())
    }

    @Test fun preformattedSourceKeepsTheOriginalPlainReply() {
        assertNull(offer("<pre>Price: 10\nQty: 2</pre>").prepare())
    }

    @Test fun literalHeadingAndSignatureRemainReadableInThePlainPart() {
        val name = "**Name** <parent@example.test>"
        val sign = "Team *Nord*\n[Site](https://example.test/privat)\n> Literal"
        val source = offer(sender = name, signature = sign)
        val selected = requireNotNull(source.prepare()?.choose(source, plainReply))
        val response = "Typed **answer** and C:\\[files]\\*"
        val (text, _) = alternatives(response + selected)
        assertTrue(text.startsWith("$response\n\n-- \n$sign\n\n$name schrieb:\n> "))
    }

    @Test fun inlineCodePreservesPunctuationAndBackslashes() {
        val content = "items[0] * x # C:\\folder & &lt;value&gt;"
        val expected = "items[0] * x # C:\\folder & <value>"
        val source = offer("<p>Use <code>$content</code></p>")
        val selected = requireNotNull(source.prepare()?.choose(source, plainReply))
        val (text, html) = alternatives(answer + selected)
        assertTrue(text.endsWith("> Use $expected"))
        assertEquals(expected, Jsoup.parseBodyFragment(html).select("blockquote code").single().wholeText())
        assertNull(offer("<code>one\ntwo</code>").prepare())
        assertNull(offer("<code>one`two</code>").prepare())
        assertNull(offer("<code>" + "x".repeat(2049) + "</code>").prepare())
    }

    @Test fun emptyTableRowsCountTowardsTheDocumentLimit() {
        val rows = "<tr></tr>".repeat(4100)
        assertNull(offer("<table><tr><td>First</td></tr>$rows</table>").prepare())
    }

    @Test fun ordinaryHyphensStayVisibleInBothAlternatives() {
        val mailbox = "reply-author@example.test"
        val source = offer(sender = "Someone <$mailbox>")
        val selected = requireNotNull(source.prepare()?.choose(source, plainReply))
        val (text, html) = alternatives(answer + selected)
        assertTrue(text.contains("<$mailbox>"))
        assertTrue(Jsoup.parseBodyFragment(html).body().text().contains("<$mailbox>"))
    }
}
