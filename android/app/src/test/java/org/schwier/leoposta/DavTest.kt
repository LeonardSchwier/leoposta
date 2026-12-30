package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class DavTest {
    @Test fun onlyExplicitHttpsCollections() {
        assertEquals("calendar.example.test", Dav.endpoint("https://calendar.example.test/work/").host)
        for (url in listOf("http://example.test/", "https://user@example.test/", "https://example.test/#other",
            "https://example.test/?secret", "https://example.test\\@other.test/")) {
            assertThrows(IllegalArgumentException::class.java) { Dav.endpoint(url) }
        }
    }

    private fun report(tag: String, data: String): String =
        """<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:$tag">
          <d:response><d:propstat><d:prop><c:$tag-data>$data</c:$tag-data></d:prop>
          <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>"""

    @Test fun readsUnfoldedContactAndCalendarEvent() {
        val contact = report("addressbook", "BEGIN:VCARD\nFN:Erika\\, Mu\n ster\nEMAIL;TYPE=work:erika@example.test\nEND:VCARD")
            .replace("addressbook-data", "address-data")
            .replace("ns:addressbook", "ns:carddav")
        assertEquals(DavItem("Erika, Muster", "erika@example.test", ""), Dav.parse(contact, false).single())
        val calendar = report("calendar", "BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:Meeting\nDTSTART;VALUE=DATE:20261230\nEND:VEVENT\nEND:VCALENDAR")
            .replace("ns:calendar", "ns:caldav")
        assertEquals(DavItem("Meeting", "", "20261230"), Dav.parse(calendar, true).single())
        assertTrue(Dav.parse(contact.replace("200 OK", "404 Missing"), false).isEmpty())
    }

    @Test fun refusesDtdAndOversizedXml() {
        for (xml in listOf("<!DOCTYPE x><x/>", "a".repeat(2_100_000))) {
            assertThrows(IllegalArgumentException::class.java) { Dav.parse(xml, false) }
        }
    }
}
