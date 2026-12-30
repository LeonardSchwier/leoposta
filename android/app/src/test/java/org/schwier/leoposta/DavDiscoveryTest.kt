package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class DavDiscoveryTest {
    private val root = "https://dav.example.test:8443/root/"
    private val card = "urn:ietf:params:xml:ns:carddav"
    private val cal = "urn:ietf:params:xml:ns:caldav"

    @Test fun directCollectionConfirmationUsesTheDirectoryRequiredForWrites() {
        val saved = DavLogin(root + "A%20B", "reader", "fixture")
        Dav.endpoint(saved.url)
        assertThrows(IllegalArgumentException::class.java) { Dav.child(saved.url, "entry.vcf") }
        val confirmed = DavDiscovery.forCollection(saved)
        assertEquals(saved.copy(url = root + "A%20B/"), confirmed)
        assertEquals(root + "A%20B/entry.vcf", Dav.child(confirmed.url, "entry.vcf").toString())
        assertEquals(confirmed, DavDiscovery.forCollection(confirmed))
        assertEquals(root + "A%20B", saved.url)
        assertEquals("https://dav.example.test/", DavDiscovery.forCollection(saved.copy(url = "https://dav.example.test")).url)
        for (invalid in listOf("http://dav.example.test/a", "https://reader@dav.example.test/a",
                root + "address?x", root + "a#b", root.padEnd(4096, 'a'))) {
            assertThrows(IllegalArgumentException::class.java) { DavDiscovery.forCollection(saved.copy(url = invalid)) }
        }
    }

    private fun xml(vararg replies: String) =
        """<d:multistatus xmlns:d="DAV:" xmlns:a="$card" xmlns:c="$cal">${replies.joinToString("")}</d:multistatus>"""

    private fun prop(body: String, status: Int = 200) = """<d:propstat><d:prop>$body</d:prop>
        <d:status>HTTP/1.1 $status Result</d:status></d:propstat>"""

    private fun row(href: String, body: String, status: Int = 200) =
        """<d:response><d:href>$href</d:href>${prop(body, status)}</d:response>"""

    private fun principal(url: String) = "<d:current-user-principal><d:href>$url</d:href></d:current-user-principal>"
    private fun calendar(types: String) = """<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
        <c:supported-calendar-component-set><c:comp name="$types"/></c:supported-calendar-component-set>"""

    @Test fun followsPrincipalAndFiltersComponentsAndFailedProperties() {
        for (kind in listOf(DavKind.Event, DavKind.Task)) {
            val visits = mutableListOf<String>()
            val results = DavDiscovery.find(root, kind) { url, depth, body ->
                visits.add("$depth " + url.encodedPath)
                require("<d:propfind" in body)
                when (url.encodedPath) {
                    "/root/" -> xml(row("/root/", principal("/principal/")))
                    "/principal/" -> xml(row("/principal/", "<c:calendar-home-set><d:href>/home/</d:href></c:calendar-home-set>"))
                    "/home/" -> xml(
                        row("/home/", "<d:resourcetype><d:collection/></d:resourcetype>"),
                        row("meetings", calendar("VEVENT") + "<d:displayname>Work &amp; travel</d:displayname>"),
                        row("/home/list/", calendar("VTODO")),
                        row("/home/denied/", calendar("VTODO"), 403),
                        row("/other/wrong/", calendar("VEVENT")),
                        row("https://other.example.test/home/leak/", calendar("VEVENT")),
                        row("mixed/", "<d:resourcetype><c:calendar/></d:resourcetype>")
                    )
                    else -> throw AssertionError()
                }
            }
            assertEquals(listOf("0 /root/", "0 /principal/", "1 /home/"), visits)
            assertEquals(if (kind == DavKind.Event) listOf("Work & travel", "mixed") else listOf("list"),
                results.map { it.title }.sorted())
            assertTrue(results.all { it.url.startsWith("https://dav.example.test:8443/home/") && it.url.endsWith('/') })
        }
    }

    @Test fun acceptsRadicalePrincipalRootAndSkipsMissingOptionalComponents() {
        val listing = """<d:resourcetype><d:collection/><a:addressbook/></d:resourcetype>"""
        val results = DavDiscovery.find(root, DavKind.Contact) { _, depth, _ ->
            if (depth == 0) xml(row("/root/", "<a:addressbook-home-set><d:href>/root/</d:href></a:addressbook-home-set>"))
            else xml(row("/root/book/", listing), row("book/", listing), row("/root/time/", calendar("VEVENT")),
                row("/root/invalid/", listing.replace("a:addressbook", "d:addressbook")))
        }
        assertEquals(listOf(DavCollection(root + "book/", "book")), results)
    }

    @Test fun neverForwardsCredentialsOutsideOriginOrIntoUnsafePaths() {
        for (unsafe in listOf("https://other.example.test/", "http://dav.example.test:8443/", "//dav.example.test:8443/",
            "https://dav.example.test/root/", "/%252f", "/../admin", "/alice?q=1", "/alice#fragment", "/alice%2fother/")) {
            var requests = 0
            assertThrows(IllegalArgumentException::class.java) {
                DavDiscovery.find(root, DavKind.Event) { _, _, _ ->
                    requests++
                    xml(row("/root/", principal(unsafe)))
                }
            }
            assertEquals(1, requests)
        }
    }

    @Test fun ignoresFailedPropstatsAndRejectsDeclarationsAndUnboundedFeeds() {
        val direct = """<d:response><d:href>/root/</d:href>${prop(principal("https://other.example.test"), 404)}
            ${prop(calendar("VEVENT"))}</d:response>"""
        assertEquals(root, DavDiscovery.find(root, DavKind.Event) { _, _, _ -> xml(direct) }.single().url)
        for (body in listOf("<!DOCTYPE x><x/>", "a".repeat(2_100_000), "<root/>", xml("<d:response>".repeat(30)))) {
            assertThrows(Exception::class.java) { DavDiscovery.find(root, DavKind.Event) { _, _, _ -> body } }
        }
        assertTrue(DavDiscovery.find(root, DavKind.Event) { _, _, _ -> xml(row("/root/", calendar("VEVENT"), 404)) }.isEmpty())
    }
}
