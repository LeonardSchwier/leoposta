package org.schwier.leoposta

import java.time.DateTimeException
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneOffset
import org.json.JSONArray
import org.json.JSONObject
import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import org.jsoup.nodes.Node
import org.jsoup.nodes.TextNode

internal class MailBookings private constructor(private val id: String) {
    val bookings = mutableListOf<MailAppointment>()
    private val text = StringBuilder()
    private val roots = mutableListOf<JSONObject>()
    private val scripts = mutableListOf<String>()
    private var quotes = false
    private var cutoff = false
    private var nodes = 0
    private var scopes = 0
    private var remaining = 2000
    val ownText: String? get() = if (quotes) text.toString() else null

    companion object {
        private val quoted = setOf("gmail_quote", "gmail_quote_container", "moz-cite-prefix", "moz-forward-container", "yahoo_quoted", "protonmail_quote")
        private val blocks = setOf("br", "p", "div", "tr", "li", "hr", "section", "table", "pre", "article", "header", "footer")
        private val attributes = mapOf("meta" to "content", "time" to "datetime", "a" to "href", "link" to "href", "img" to "src", "data" to "value")
        private val whitespace = Regex("""[\x00-\x20\x7f-\x9f]++""")
        private val iso = Regex("""([0-9]{4}-[0-9]{2}-[0-9]{2})(?:[T ]([0-9]{2}):([0-9]{2})(?::([0-9]{2})(?:\.[0-9]{1,9})?)?(Z|[+-][0-9]{2}(?::?[0-9]{2})?)?)?""")

        fun read(html: String, id: String): MailBookings? {
            if (html.length > 1_000_000 || html.count { it == '<' } > 4096) return null
            return try {
                val reader = MailBookings(id)
                if (!reader.visit(Jsoup.parse(html), 0, null, null, 0)) return null
                for (root in reader.roots) reader.walk(root, 0)
                for (script in reader.scripts) {
                    if (reader.bookings.size >= 5 || reader.remaining <= 0) break
                    MailBookingJson(script).read()?.let { reader.walk(it, 0) }
                }
                reader
            } catch (_: RuntimeException) {
                null
            }
        }
    }

    private fun append(target: StringBuilder, value: String, max: Int) {
        if (target.length < max) target.append(value, 0, minOf(max - target.length, value.length))
    }

    private fun visit(node: Node, depth: Int, parent: JSONObject?, capture: StringBuilder?, scopeDepth: Int): Boolean {
        if (depth > 64 || ++nodes > 12_000) return false
        if (cutoff) return true
        if (node is TextNode) {
            append(text, node.wholeText, 40_000)
            if (capture != null) append(capture, node.wholeText, 500)
            return true
        }
        if (node !is Element) return true
        val tag = node.normalName()
        val classes = node.classNames()
        if (node.id().endsWith("divRplyFwdMsg", true) || node.id().endsWith("appendonsend", true) ||
            classes.any { it.equals("OutlookMessageHeader", true) }) {
            quotes = true
            cutoff = true
            return true
        }
        if (tag == "blockquote" || classes.any { it.lowercase() in quoted }) {
            quotes = true
            append(text, "\n", 40_000)
            return true
        }
        if (tag == "script") {
            if (node.attr("type").trim().equals("application/ld+json", true) && scripts.size < 20) {
                val source = node.data()
                if (source.length <= 100_000) scripts.add(source)
            }
            return true
        }
        if (tag in setOf("style", "title", "template", "noscript") || node.hasAttr("hidden")) return true
        if (tag in blocks) append(text, "\n", 40_000)
        val props = node.attr("itemprop").take(500).split(' ').filter { it.isNotEmpty() }.take(5)
        fun add(value: Any) {
            if (parent == null) return
            for (prop in props) if (!parent.has(prop) && parent.length() < 100) parent.put(prop, value)
        }
        var item = parent
        var buffer = capture
        var level = scopeDepth
        if (node.hasAttr("itemscope")) {
            if (++scopes > 200 || ++level > 8) return false
            item = JSONObject().put("@type", node.attr("itemtype").take(500).substringBefore(' '))
            if (parent != null && props.isNotEmpty()) add(item) else roots.add(item)
            buffer = null
        } else if (parent != null && props.isNotEmpty()) {
            val attr = attributes[tag]?.takeIf { node.hasAttr(it) } ?: "content"
            if (node.hasAttr(attr)) add(node.attr(attr).take(500)) else buffer = StringBuilder()
        }
        for (child in node.childNodes()) if (!visit(child, depth + 1, item, buffer, level)) return false
        if (buffer != null && buffer !== capture) add(buffer.toString().replace('\n', ' ').trim())
        if (tag in blocks && tag != "br") append(text, "\n", 40_000)
        return true
    }

    private fun walk(node: Any?, depth: Int) {
        if (bookings.size >= 5 || depth > 8 || remaining <= 0) return
        when (node) {
            is JSONObject -> {
                remaining--
                val found = booking(node)
                if (found != null && bookings.none { it.uid == found.uid }) bookings.add(found)
                val keys = node.keys()
                while (keys.hasNext() && remaining > 0 && bookings.size < 5) walk(node.opt(keys.next()), depth + 1)
            }
            is JSONArray -> {
                remaining--
                for (i in 0 until node.length()) walk(node.opt(i), depth + 1)
            }
        }
    }

    private fun JSONObject.field(key: String): Any? = when (val v = opt(key)) {
        is JSONArray -> v.opt(0)
        else -> v
    }

    private fun JSONObject.child(key: String) = field(key) as? JSONObject ?: JSONObject()

    private fun JSONObject.clean(key: String): String {
        val raw = field(key)
        if (raw !is String && raw !is Number) return ""
        return raw.toString().take(500).replace(whitespace, " ").trim().take(200)
    }

    private fun JSONObject.name(key: String) = if (field(key) is JSONObject) child(key).clean("name") else clean(key)

    private fun JSONObject.address(): String {
        if (field("address") !is JSONObject) return clean("address")
        val address = child("address")
        val town = titled(address.clean("postalCode"), address.clean("addressLocality"))
        return joined(address.clean("streetAddress"), town)
    }

    private fun JSONObject.place(key: String) = joined(name(key), child(key).address()).take(200)
    private fun joined(vararg parts: String) = parts.filter { it.isNotEmpty() }.joinToString(", ")
    private fun titled(vararg parts: String) = parts.filter { it.isNotEmpty() }.joinToString(" ")

    private class Moment(val time: LocalDateTime, val utc: Boolean, val allDay: Boolean)

    private fun moment(value: String): Moment? {
        if (value.length > 40) return null
        val fields = iso.matchEntire(value.trim())?.groupValues ?: return null
        return try {
            val date = LocalDate.parse(fields[1])
            if (date.year !in 2000..2100) return null
            if (fields[2].isEmpty()) return Moment(date.atStartOfDay(), false, true)
            val local = date.atTime(fields[2].toInt(), fields[3].toInt(), fields[4].toIntOrNull() ?: 0)
            if (fields[5].isEmpty()) return Moment(local, false, false)
            val offset = ZoneOffset.of(fields[5])
            if (offset.totalSeconds !in -50400..50400) return null
            Moment(local.minusSeconds(offset.totalSeconds.toLong()), true, false)
        } catch (_: DateTimeException) {
            null
        }
    }

    private fun booking(r: JSONObject): MailAppointment? {
        if ("Cancelled" in r.clean("reservationStatus")) return null
        val type = r.clean("@type").substringAfterLast('/').substringAfterLast('#')
        val item = r.child("reservationFor")
        val name = item.clean("name")
        fun event(title: String, location: String, from: String, to: String, inclusive: Boolean = false): MailAppointment? {
            val start = moment(from) ?: return null
            val end = moment(to)?.takeIf { it.utc == start.utc && it.allDay == start.allDay && it.time > start.time }
            val until = when {
                end == null -> if (start.allDay) start.time.plusDays(1) else start.time.plusHours(1)
                inclusive && start.allDay -> end.time.plusDays(1)
                else -> end.time
            }
            return MailAppointments.create(id, title.take(200), start.time, until, start.utc, start.allDay, location)
        }
        return when (type) {
            "FlightReservation", "TrainReservation", "BusReservation" -> {
                val mode = type.removeSuffix("Reservation")
                val stop = when (mode) {
                    "Flight" -> "Airport"
                    "Train" -> "Station"
                    else -> "BusStop"
                }
                fun station(key: String) = item.name(key).ifEmpty { item.child(key).clean("iataCode") }
                val from = station("departure$stop")
                val to = station("arrival$stop")
                val route = listOf(from, to).filter { it.isNotEmpty() }.joinToString(" → ")
                val code = if (mode == "Flight") item.child("airline").clean("iataCode").ifEmpty { item.child("provider").clean("iataCode") } else ""
                val number = code + item.clean(mode.lowercase() + "Number")
                event(titled(mode, number, route), from, item.clean("departureTime"), item.clean("arrivalTime"))
            }
            "LodgingReservation" -> event(
                name.ifEmpty { "Accommodation" }, item.address(), r.clean("checkinTime").ifEmpty { r.clean("checkinDate") },
                r.clean("checkoutTime").ifEmpty { r.clean("checkoutDate") }, true
            )
            "FoodEstablishmentReservation" -> event(
                "Table at " + name.ifEmpty { "the restaurant" }, r.place("reservationFor"), r.clean("startTime"), r.clean("endTime")
            )
            "RentalCarReservation" -> event(
                titled("Rental car", r.name("provider").ifEmpty { name }), r.place("pickupLocation"), r.clean("pickupTime"), r.clean("dropoffTime")
            )
            "EventReservation" -> if ("Cancelled" in item.clean("eventStatus")) null else event(
                name.ifEmpty { "Event" }, item.place("location"), item.clean("startDate").ifEmpty { r.clean("startTime") },
                item.clean("endDate").ifEmpty { r.clean("endTime") }, true
            )
            else -> null
        }
    }
}
