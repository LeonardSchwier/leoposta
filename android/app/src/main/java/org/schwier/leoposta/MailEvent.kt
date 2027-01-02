package org.schwier.leoposta

import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneId
import java.util.Base64

private const val COPY = "X-LEOPOSTA-MAIL-COPY"
private const val STAMP = "X-LEOPOSTA-MAIL-STAMP"
private const val PRODUCT = "PRODID:-//leoposta//EN"
private val header = listOf("VERSION:2.0", PRODUCT)

internal class MailEvent private constructor(
    private val uid: String, val title: String, val location: String, private val begins: InviteTime,
    private val finishes: InviteTime?, private val meeting: String?, private val sequence: Int, private val stamp: String,
    val account: String, private val organizer: String?, val cancelled: Boolean, val replaceable: Boolean
) {
    companion object {
        fun of(event: Invitation) = MailEvent(event.uid, event.title, event.location, InviteTime.fromWire(event.start),
            event.end?.let { InviteTime.fromWire(it) }, event.meeting?.toString(), event.sequence, event.stamp,
            event.recipient, event.organizer, event.cancelled, event.canRespond || event.canRemove)

        fun of(appointment: MailAppointment, account: String): MailEvent {
            val begins = InviteTime.fromWire(appointment.start)
            val finishes = InviteTime.fromWire(appointment.end)
            require(finishes.after(begins) && begins.allDay == appointment.allDay)
            require(appointment.uid.matches(Regex("mail-[0-9a-f]{32}@leoposta[.]invalid")))
            val title = inviteLabel(appointment.title, 300).ifBlank { "Termin" }
            return MailEvent(appointment.uid, title, inviteLabel(appointment.location.take(512), 512), begins,
                finishes, null, 0, "", inviteMailbox(account), null, false, false)
        }
    }

    private val token = invitationKey(uid, organizer, account)
    fun represents(event: Invitation) = token == invitationKey(event.uid, event.organizer, event.recipient) &&
        sequence == event.sequence && stamp == event.stamp && title == event.title && location == event.location &&
        begins.wire == event.start && finishes?.wire == event.end && cancelled == event.cancelled &&
        meeting == event.meeting?.toString()

    val file = "leoposta-" + token + ".ics"
    val id = FileBlock("VEVENT").apply { properties.add(FileProperty("UID:" + uid)) }.uid()
    fun display(zone: ZoneId) = begins.display(finishes, zone)
    override fun toString() = "MailEvent(redacted)"

    private fun properties() = buildList {
        add("UID:" + uid)
        add("SEQUENCE:" + sequence)
        if (stamp.isNotEmpty()) add(STAMP + ":" + stamp)
        add(begins.line("DTSTART"))
        if (finishes != null) add(finishes.line("DTEND"))
        add("SUMMARY:" + inviteText(title))
        if (location.isNotEmpty()) add("LOCATION:" + inviteText(location))
        if (meeting != null) add("URL:" + meeting)
    }

    private fun marker(lines: List<String>): String {
        val content = (listOf(token) + lines.sorted()).joinToString("\n").toByteArray()
        val digest = MessageDigest.getInstance("SHA-256").digest(content)
        return COPY + ":" + Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
    }

    fun wire(now: Instant): String {
        require(!cancelled)
        val lines = properties() + ("DTSTAMP:" + inviteStamp(now))
        return fileWire(listOf("BEGIN:VCALENDAR") + header + "BEGIN:VEVENT" + lines + marker(lines) +
            "END:VEVENT" + "END:VCALENDAR")
    }

    fun compare(stored: FileBlock, remove: Boolean): MailChange {
        if (stored.properties.map { it.raw }.sorted() != header.sorted()) return MailChange.Protected
        val row = stored.children.singleOrNull() ?: return MailChange.Protected
        if (row.type != "VEVENT" || row.children.isNotEmpty()) return MailChange.Protected
        val fingerprint = row.fields(COPY).singleOrNull() ?: return MailChange.Protected
        val lines = row.properties.filterNot { it === fingerprint }.map { it.raw }
        if (marker(lines) != fingerprint.raw) return MailChange.Protected
        val previous = row.one("SEQUENCE")?.toIntOrNull() ?: return MailChange.Protected
        val earlier = row.one(STAMP).orEmpty()
        if (previous > sequence || (previous == sequence && earlier > stamp)) return MailChange.Protected
        if (remove) return if (replaceable) MailChange.Remove else MailChange.Protected
        if (properties().sorted() == lines.filterNot { it.startsWith("DTSTAMP:") }.sorted()) return MailChange.Current
        return if (replaceable && (previous < sequence || earlier < stamp)) MailChange.Update else MailChange.Protected
    }
}
