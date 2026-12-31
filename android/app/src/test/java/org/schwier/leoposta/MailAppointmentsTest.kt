package org.schwier.leoposta

import java.io.File
import java.time.Instant
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class MailAppointmentsTest {
    private val sent = Instant.parse("2026-12-26T10:00:00Z").toEpochMilli()
    private fun find(text: String = "", html: String = "", subject: String = "Meeting", bulk: Boolean = false) =
        MailAppointments.extract(subject, text, html, sent, "<a/b@example.test>", bulk)

    @Test fun sharedExamples() {
        val contract = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
            .map { it.resolve("docs/contracts/mail-calendar.json") }.first { it.isFile }.readText().let(::JSONObject)
        val examples = contract.getJSONArray("examples")
        assertTrue(examples.length() >= 7)
        for (i in 0 until examples.length()) {
            val sample = examples.getJSONObject(i)
            val actual = MailAppointments.extract(
                sample.getString("subject"), sample.getString("text"), sample.optString("html"),
                Instant.parse(contract.getString("sent")).toEpochMilli(), sample.getString("id"), sample.optBoolean("bulk")
            )
            val expected = sample.getJSONArray("expected")
            assertEquals(sample.getString("key"), expected.length(), actual.size)
            actual.forEachIndexed { index, event ->
                val row = expected.getJSONObject(index)
                assertEquals(row.getString("title"), event.title)
                assertEquals(row.getString("start"), event.start)
                assertEquals(row.getString("end"), event.end)
                assertEquals(row.getString("uid"), event.uid)
                assertFalse(event.allDay)
            }
        }
    }

    @Test fun titleAndIdentity() {
        val event = find("12.01.2027 14:00", subject = "WG: AW: Re: Grüße #&+/.\"\\").single()
        assertEquals("mail-5c28214f0cc7e0cb15c0140c1fe81200@leoposta.invalid", event.uid)
        assertEquals("12.01.2027 14:00", event.context)
        assertFalse(event.toString().contains("Grüße"))
        assertFalse(event.toString().contains(event.start))
        assertEquals("Appointment", find(event.context, subject = "(No Subject)").single().title)
    }

    @Test fun datesAndRanges() {
        for ((text, span) in mapOf(
            "12. Januar von 14 bis 16 Uhr" to "20270112T140000/20270112T160000",
            "am 12.1. ab 9.30 Uhr" to "20270112T093000/20270112T103000",
            "Datum: 03.02.2027\nUhrzeit: 18:15" to "20270203T181500/20270203T191500",
            "3. März 2027, 10:00–11:30 Uhr" to "20270303T100000/20270303T113000",
            "12th of January at 7:30pm" to "20270112T193000/20270112T203000",
            "Jan 12 from 3 to 4 pm" to "20270112T150000/20270112T160000",
            "January 12 at 12:30 a.m." to "20270112T003000/20270112T013000",
            "12.01.2027 um 12:30 am Markt" to "20270112T123000/20270112T133000",
            "2027-01-12 23:30-00:15 CET" to "20270112T223000Z/20270112T231500Z",
            "12.01.2027 14:00 (GMT+5:30)" to "20270112T083000Z/20270112T093000Z",
            "12.01.2027 00:00 CEST" to "20270111T220000Z/20270111T230000Z",
            "26.12.2026 12:01" to "20261226T120100/20261226T130100"
        )) {
            val event = find(text).single()
            assertEquals(text, span, event.start + "/" + event.end)
        }
    }

    @Test fun refusals() {
        for (text in listOf(
            "26.12.2026 12:00", "3 December at 10:00", "31.02.2027 10:00", "you may 5 at 3pm",
            "Version 1.2.3 14:00", "12.01.2027 5 am Lager", "12.01.2027 25:00", "January 12 at 4:65",
            "-- \n", "-----Original Message-----\n", "On Monday someone wrote:\n", "Am Montag schrieb jemand:\n",
            "*From:* Guest\n*Sent:* Monday\n", "Von: Gast\nGesendet: Montag\n", "________\n", " > "
        )) {
            val body = if (text.endsWith('\n') || text.endsWith("> ")) text + "12.01.2027 14:00" else text
            assertTrue(text, find(body).isEmpty())
        }
        for (zone in listOf("(EST)", "[PST]", "PT", "Eastern Time", "London time", "UTC+14:30", "UTC+0265", "+0200", "-05:00", "(-05:00)", "Europe/Berlin")) {
            assertTrue(zone, find("12.01.2027 14:00 $zone").isEmpty())
        }
    }

    @Test fun boundedDistinctSuggestions() {
        val text = listOf(1, 2, 2, 3, 4).joinToString("\n") { "$it.02.2027 10:00" }
        assertEquals(listOf("20270201T100000", "20270202T100000", "20270203T100000"), find(text).map { it.start })
        assertTrue(find("1.".repeat(20000) + "\n$text").isEmpty())
        assertTrue(find(text, bulk = true).isEmpty())
    }

    private fun script(data: String) = """<script type="application/ld+json">$data</script>"""
    private val event = """{"@type":"EventReservation","startTime":"2027-03-04T20:00Z"}"""

    @Test fun quoteBoundaries() {
        val text = "12.01.2027 14:00"
        val quotedBooking = script(event)
        for (html in listOf(
            "<blockquote>$text$quotedBooking</blockquote>", "<div class='gmail_quote'>$text</div>",
            "<div id='divRplyFwdMsg'>Guest</div><p>$text</p>", "<div class='moz-forward-container'>$text</div>"
        )) assertTrue(find(text, html).isEmpty())
        assertEquals("20270113T090000", find(text, "<p>13.01.2027 9:00</p><blockquote>$text</blockquote>").single().start)
    }

    @Test fun bookingPriorityAndCap() {
        val flight = """{"@type":"FlightReservation","reservationFor":{"airline":{"iataCode":"XY"},"flightNumber":"17",
            "departureAirport":{"name":"Berlin"},"arrivalAirport":{"name":"Rome"},
            "departureTime":"2027-01-12T09:00:00+01:00","arrivalTime":"2027-01-12T11:00:00+01:00"}}"""
        val result = find("12.01.2027 14:00", script(flight)).single()
        assertEquals("Flight XY17 Berlin → Rome", result.title)
        assertEquals("Berlin", result.location)
        assertEquals("20270112T080000Z", result.start)
        assertEquals("20270112T100000Z", result.end)
        val graph = (1..7).joinToString(",") { event.replace("03-04", "03-0$it") }
        assertEquals(5, find(html = script("""{"@graph":[$graph,$graph]}"""), bulk = true).size)
    }

    @Test fun lodgingMicrodata() {
        val html = """<div itemscope itemtype="http://schema.org/LodgingReservation">
            <div itemprop="reservationFor" itemscope><span itemprop="name">Hotel <b>Muster</b> &amp; Sons</span>
            <div itemprop="address" itemscope><span itemprop="addressLocality">Musterstadt</span></div></div>
            <time itemprop="checkinDate" datetime="2027-02-01"></time>
            <time itemprop="checkoutDate" datetime="2027-02-03"></time></div>"""
        val booking = find(html = html).single()
        assertEquals("Hotel Muster & Sons", booking.title)
        assertEquals("Musterstadt", booking.location)
        assertTrue(booking.allDay)
        assertEquals("20270201", booking.start)
        assertEquals("20270204", booking.end)
    }

    @Test fun malformedOrCancelledBookings() {
        for (data in listOf(
            event + "junk", event + event, event.replace("\"@type\"", "'@type'"),
            event.replace("20:00Z", "20:00+02:99"), event.replace("03-04", "02-29"),
            event.replace("EventReservation", "Event"), event.replace("{", """{"reservationStatus":"ReservationCancelled","""),
            "[".repeat(20000) + event + "]".repeat(20000), " ".repeat(100001) + event
        )) assertTrue(find(html = script(data)).isEmpty())
        assertTrue(find(html = "<div>".repeat(200000) + script(event)).isEmpty())
    }

    @Test fun strictJsonBoundaries() {
        for (data in listOf(
            event.dropLast(1) + ",}", event.dropLast(1) + ""","@type":"FlightReservation"}""",
            event.dropLast(1) + ""","name":"\q"}""", event.dropLast(1) + ""","extra":01}""",
            event.dropLast(1) + ""","extra":undefined}""", "[" + "null,".repeat(4001) + event + "]",
            "[".repeat(12) + event + "]".repeat(12)
        )) assertTrue(find(html = script(data)).isEmpty())
        val valid = event.dropLast(1) + ""","extra":[true,-1.23e2,false,null],"reservationFor":{"name":"\u0041 \"/\\{["}}"""
        assertEquals("A \"/\\{[", find(html = script(valid)).single().title)
    }

    @Test fun nestedQuotesAndHiddenMarkup() {
        val date = "12.01.2027 14:00"
        val inside = script(event)
        for (html in listOf(
            "<section><blockquote><div><blockquote>$date</blockquote>$inside</div></blockquote></section>",
            "<div class='other gmail_quote'><div itemscope itemtype='EventReservation'><meta itemprop='startTime' content='2027-01-12T14:00'></div></div>",
            "<blockquote></blockquote><style>$date</style><script>$date</script>",
            "<div>".repeat(100) + inside,
            "x".repeat(1_000_001)
        )) assertTrue(find(date, html).isEmpty())
        assertTrue(find("12.01.2027\r\n> 14:00").isEmpty())
        assertTrue(find("12.01.2027\r\n>\r\n14:00").isEmpty())
    }

    @Test fun defaultsAndInvalidZones() {
        val local = find(html = script(event.replace("20:00Z", "23:30"))).single()
        assertEquals("20270305T003000", local.end)
        val day = find(html = script(event.replace("T20:00Z", ""))).single()
        assertEquals("20270305", day.end)
        assertTrue(day.allDay)
        for (suffix in listOf("GMT+15", "(UTC+02:99)", "UTC+14:01", "UTC +02:00", "CET+1", "(MSK)", "[-0700]")) {
            assertTrue(suffix, find("12.01.2027 14:00 $suffix").isEmpty())
        }
        assertTrue(find("21.11. um 14 Uhr").isEmpty())
        assertTrue(find("12.01.2027 14:00", subject = "Subject", bulk = true).isEmpty())
    }
}
