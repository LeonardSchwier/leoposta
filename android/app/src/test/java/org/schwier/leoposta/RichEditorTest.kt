package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class RichEditorTest {
    @Test fun onlyFixedFormattingValuesBecomeMarkup() {
        val html = RichText.html("[u]Text[/u] [color=#155DB6]**Blue**[/color] [size=5]Large[/size]")
        assertTrue(html.contains("<u>Text</u>"))
        assertTrue(html.contains("<font color=\"#155DB6\"><strong>Blue</strong></font>"))
        assertTrue(html.contains("<font size=\"5\">Large</font>"))
        assertFalse(RichText.html("[color=red onclick=x]wrong[/color]").contains("<font"))
        assertFalse(RichText.html("[size=400]wrong[/size]").contains("<font"))
    }

    @Test fun linksAreValidatedAndEscapedWithoutLoading() {
        val url = "https://example.test/a?x=1&y=2"
        assertEquals("[Label]($url)", RichText.link("Label", url))
        assertTrue(RichText.html("[Label]($url)").contains("href=\"https://example.test/a?x=1&amp;y=2\""))
        for (invalid in listOf("https://a@example.test/", "http://example.test/", "javascript:alert(1)", "file:///local")) {
            assertNull(RichText.link("text", invalid))
            assertFalse(RichText.html("[test]($invalid)").contains("<a "))
        }
    }

    @Test fun formattedClipboardStripsActiveContentAndRetainsTableAndList() {
        val source = """<style>tracking</style><img src="https://tracking.example.test/pixel">
            <ul><li><b>Yes</b></li></ul><table><tr><th>One</th><th>Two</th></tr>
            <tr><td>12</td><td>34</td></tr></table><a href="javascript:bad()">label</a>
            <a href="https://example.test/page">friends</a><script>hidden</script>"""
        val html = RichText.html(RichText.pasteHtml(source))
        assertTrue(html.contains("<li><strong>Yes</strong></li>"))
        assertTrue(html.contains("<table>"))
        assertTrue(html.contains("<td>34</td>"))
        assertTrue(html.contains("<a href=\"https://example.test/page\">friends</a>"))
        assertTrue(html.contains("label"))
        for (unwanted in listOf("tracking", "<img", "javascript", "hidden")) assertFalse(html.contains(unwanted))
    }

    @Test fun pasteAsPlainProtectsMarkdownAndFormattingCanBeRemoved() {
        val plain = "**literal**\n- list\n[u]not underlined[/u]"
        val html = RichText.html(RichText.literal(plain))
        assertFalse(html.contains("<strong>"))
        assertFalse(html.contains("<li>"))
        assertFalse(html.contains("<u>"))
        assertTrue(html.contains("**literal**"))
        assertEquals("Title\nhello test", RichText.unformat("# Title\n**hello** [u]test[/u]"))
    }
}
