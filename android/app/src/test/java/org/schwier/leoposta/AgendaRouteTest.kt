package org.schwier.leoposta

import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.CancellationException
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test

class AgendaRouteTest {
    private val date = LocalDate.of(2027, 2, 10)
    private val zone = ZoneId.of("Europe/Berlin")
    private val login = DavLogin("https://dav.example.test/book/", "fixture", "pass")
    private val raw = listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:VEVENT", "UID:item", "SUMMARY:Planning",
        "DTSTART:20270210T090000", "DTEND:20270210T103000", "RRULE:FREQ=DAILY;COUNT=2",
        "X-EXAMPLE:keep", "END:VEVENT", "END:VCALENDAR").joinToString("\r\n")
    private fun row(source: String = raw) = DavResource("/book/one.ics", "\"first\"", DavDocument(source, DavKind.Event))

    @Test fun listAndCalendarUseTheActualExtraTime() {
        val extra = row(raw.replace("RRULE:FREQ=DAILY;COUNT=2", "RDATE:20270211T170000"))
        val next = date.plusDays(1)
        val results = agendaMatches(listOf(extra), listOf(date, next), zone, "17:00") {}
        assertFalse(results.incomplete)
        val item = requireNotNull(results.rows.single().item)
        assertSame(extra, item.row)
        assertEquals(next, item.date)
        assertEquals("2027-02-11 17:00:00", item.moment("DTSTART"))
        assertEquals("2027-02-11 18:30:00", item.moment("DTEND"))
        val master = agendaMatches(listOf(extra), listOf(next), zone, "09:00") {}
        assertTrue(master.rows.isEmpty())
        val byName = agendaMatches(listOf(extra), listOf(date, next), zone, "plann") {}
        assertEquals(listOf(date, next), byName.rows.map { it.item?.date })
    }

    @Test fun projectedListShowsOneEntryPerOccurrenceOnItsLocalDate() {
        val span = row(raw.replace("20270210T090000", "20270210").replace("20270210T103000", "20270213")
            .replace("RRULE:FREQ=DAILY;COUNT=2", ""))
        val window = List(3) { date.plusDays(it.toLong()) }
        val trip = agendaMatches(listOf(span), window, zone, "") {}
        assertEquals(1, trip.rows.size)
        assertSame(span, trip.rows.single().row)
        val later = row(raw.replace("20270210T090000", "20270210T233000Z").replace("20270210T103000", "20270211T010000Z")
            .replace("RRULE:FREQ=DAILY;COUNT=2", ""))
        val shifted = agendaMatches(listOf(later), window, zone, "") {}
        assertEquals(date.plusDays(1), shifted.rows.single().displayDate)
        assertEquals("2027-02-11 00:30:00", requireNotNull(shifted.rows.single().item).moment("DTSTART"))
        val evening = row(raw.replace("RRULE:FREQ=DAILY;COUNT=2", "RDATE:20270210T170000"))
        val both = agendaMatches(listOf(evening), window, zone, "") {}
        assertEquals(listOf(9, 17), both.rows.map { it.item?.start?.hour })
    }

    @Test fun aResourceWithOnlyAdditionalDatesStillRequiresWholeSeriesActions() {
        val source = raw.replace("RRULE:FREQ=DAILY;COUNT=2", "RDATE:20270211T170000")
        val item = row(source)
        val events = agendaMatches(listOf(item), listOf(date, date.plusDays(1)), zone, "") {}
        assertEquals(2, events.rows.size)
        for (match in events.rows) {
            assertTrue(match.row.document.eventSeries)
            assertFalse(match.row.document.canEditOccurrence())
            assertTrue(match.row.editableIn(login))
            assertFalse(AgendaShift.canShift(requireNotNull(match.item), zone))
        }
        assertTrue(row().document.eventSeries)
        val single = row(source.replace("RDATE:20270211T170000", ""))
        assertFalse(single.document.eventSeries)
    }

    @Test fun editsOfAnOccurrenceUseTheSelectedClientAndOnlyTheOriginalResource() {
        val requests = mutableListOf<Request>()
        val client = DavClient {
            OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                requests.add(request)
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(204).message("Saved")
                    .body("".toResponseBody()).build()
            }
        }
        val fields = mapOf("SUMMARY" to "Exception")
        val next = date.plusDays(1)
        val grant = DavAccess()
        client.event(login, row(), next, fields, grant::checkActive)
        val update = requests.single()
        assertEquals("PUT", update.method)
        assertEquals("https://dav.example.test/book/one.ics", update.url.toString())
        assertEquals("\"first\"", update.header("If-Match"))
        val message = Buffer()
        requireNotNull(update.body).writeTo(message)
        val parsed = DavDocument(message.readUtf8(), DavKind.Event)
        assertEquals("Exception", parsed.instance(next).field("SUMMARY"))
        assertEquals("Planning", parsed.field("SUMMARY"))
        assertEquals("keep", parsed.field("X-EXAMPLE"))
        client.event(login, row(), next, null, grant::checkActive)
        assertEquals("PUT", requests.last().method)
        assertEquals("\"first\"", requests.last().header("If-Match"))
        client.event(login, row(), null, null, grant::checkActive)
        assertEquals("DELETE", requests.last().method)
        assertEquals("\"first\"", requests.last().header("If-Match"))
        grant.revoke()
        assertThrows(CancellationException::class.java) {
            client.event(login, row(), next, fields, grant::checkActive)
        }
        assertEquals(3, requests.size)
    }
}
