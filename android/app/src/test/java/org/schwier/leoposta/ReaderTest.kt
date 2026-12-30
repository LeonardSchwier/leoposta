package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class ReaderTest {
    @Test fun noActiveOrRemoteContent() {
        val html = """<style>tracking</style><script>tracker()</script><meta http-equiv=refresh content="1;url=https://example.test">
            <iframe src="https://example.test/">frame</iframe><img src="https://example.test/" alt="Bild">
            <form><button>submit</button></form><svg><text>hidden</text></svg><p><strong>Hello</strong> world</p>"""
        val result = readerContent(html, "")
        val text = result.runs.joinToString("") { it.text }
        assertTrue("Hello world" in text)
        assertTrue(result.runs.any { it.bold && "Hello" in it.text })
        assertTrue(result.blocked)
        for (blocked in listOf("tracking", "tracker()", "frame", "submit", "hidden", "https://example.test/")) {
            assertFalse(text.contains(blocked))
        }
    }

    @Test fun linkDomainIsIndependentOfSuppliedLabelAndBase() {
        val result = readerContent("""<base href="https://base.example.test"><a href="https://target.example.test/q?a=1&amp;b=2">friendly.example.test</a>
            <a href="/relative">relative</a><a href="javascript:alert(1)">script</a>""", "")
        assertEquals("target.example.test", result.runs.mapNotNull { it.link }.distinct().single().host)
        for (value in listOf("file:///tmp/x", "intent://x", "https://trusted.example.test@target.example.test/",
            "https://target.example.test:123/", "https://target.example.test/\u202Etxt", "http://example.test/")) {
            assertNull(readerLink(value))
        }
    }

    @Test fun untrustedHeadersWarnWithoutTreatingPassAsProof() {
        val headers = "Authentication-Results: mx.example.test;\r\n dkim=pass; spf=fail\r\nReply-To: reply@example.test\r\nFrom: user@example.test\r\n\r\nbody"
        val output = readerHeaderSummary(headers)
        assertTrue(output.any { "SPF" in it && "FAIL" in it })
        assertTrue(output.any { "Reply-To" in it })
        assertFalse(output.any { "body" in it })
        assertTrue(readerHeaderSummary("Authentication-Results: mx; dmarc=pass").none { "PASS" in it })
    }

    @Test fun boundedFallbackAndPlainDisplay() {
        val result = readerContent("<script>bad()</script>", "<b>literal</b>")
        assertEquals("<b>literal</b>", result.runs.single().text)
        assertTrue(readerContent("<b>".repeat(10000), "fallback").limited)
        assertTrue(readerContent("", "x".repeat(900000)).limited)
    }
}
