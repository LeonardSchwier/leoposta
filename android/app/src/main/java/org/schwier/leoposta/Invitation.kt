package org.schwier.leoposta

import java.time.Instant
import java.time.ZoneId
import java.util.Locale
import javax.mail.internet.InternetAddress
import okhttp3.HttpUrl

internal enum class InviteAnswer(val label: String, val subject: String) {
    ACCEPTED("Zusagen", "Zusage"), TENTATIVE("Vielleicht", "Vorläufige Zusage"), DECLINED("Absagen", "Absage")
}

internal class InviteReply(val from: String, val to: String, val title: String, val answer: InviteAnswer, val calendar: String) {
    override fun toString() = "InviteReply(redacted)"
}

internal fun inviteText(value: String): String = value.replace("\\", "\\\\").replace(",", "\\,").replace(";", "\\;")

internal fun inviteLabel(value: String, limit: Int): String {
    require(value.length <= limit)
    return value.filterNot { it.isISOControl() || it.category == CharCategory.FORMAT }.trim()
}

internal fun inviteMailbox(value: String): String {
    require(value.length in 3..254 && validRecipient(value))
    val parsed = InternetAddress(value, true)
    parsed.validate()
    require(!parsed.isGroup && parsed.address == value && parsed.personal == null)
    return value
}

private fun FileProperty.address(): String {
    val parameters = distinctParameters(raw.dropLast(value.length + 1))
    require(parameters.none { it in setOf("SENT-BY", "DELEGATED-TO", "DELEGATED-FROM", "MEMBER", "SCHEDULE-AGENT") })
    require(value.startsWith("mailto:", true))
    return inviteMailbox(value.substring(7))
}

internal class Invitation private constructor(
    val uid: String, val sequence: Int, val stamp: String, val title: String, val location: String,
    val organizer: String?, val recipient: String, val canRespond: Boolean, val cancelled: Boolean, val canRemove: Boolean,
    private val begins: InviteTime, private val finishes: InviteTime?, internal val document: DavDocument
) {
    val start get() = begins.wire
    val end get() = finishes?.wire
    val meeting: HttpUrl? get() = if (cancelled) null else document.meetingLinks().firstOrNull()
    fun display(zone: ZoneId) = begins.display(finishes, zone)
    override fun toString() = "Invitation(redacted)"

    companion object {
        fun read(bytes: ByteArray, mimeMethod: String?, from: String, account: String): Invitation {
            require(bytes.size in 1..262144)
            val source = bytes.decodeToString(throwOnInvalidSequence = true)
            val calendar = readInvitationFile(source)
            val method = calendar.one("METHOD")?.uppercase(Locale.ROOT) ?: "PUBLISH"
            require(method in setOf("REQUEST", "CANCEL", "PUBLISH"))
            require(mimeMethod == null || method.equals(mimeMethod, true))
            val event = calendarEntries(calendar).single()
            require(event.type == "VEVENT")
            require(event.properties.none {
                it.name in setOf("METHOD", "DURATION", "RRULE", "RDATE", "EXRULE", "EXDATE", "RECURRENCE-ID")
            })
            val document = DavDocument(source, DavKind.Event)
            val uid = requireNotNull(event.one("UID"))
            require(uid.isNotBlank() && uid.length <= 1024 && uid == inviteLabel(uid, 1024))
            val sequence = event.one("SEQUENCE")?.let {
                require(it.length in 1..10 && it.all { c -> c in '0'..'9' })
                it.toInt()
            } ?: 0
            val stamp = event.one("DTSTAMP").orEmpty()
            if (method != "PUBLISH" || stamp.isNotEmpty()) {
                require(stamp.length == 16 && stamp.endsWith('Z'))
                InviteTime.fromWire(stamp)
            }
            val begin = InviteTime.read(event.fields("DTSTART").single())
            val ends = event.fields("DTEND").also { require(it.size <= 1) }.firstOrNull()?.let { InviteTime.read(it) }
            require(ends == null || ends.after(begin))
            for (field in event.fields("DTSTART") + event.fields("DTEND")) checkInviteZone(calendar, field)
            require(event.fields("SUMMARY").size <= 1 && event.fields("LOCATION").size <= 1)
            val title = inviteLabel(document.field("SUMMARY"), 300).ifBlank { "Termin" }
            val location = inviteLabel(document.field("LOCATION"), 512)
            val organizer = event.fields("ORGANIZER").also { require(it.size <= 1) }.firstOrNull()?.address()
            val cancelled = method == "CANCEL" || event.one("STATUS").equals("CANCELLED", true)
            if (method != "PUBLISH") require(organizer != null && organizer.equals(from, true))
            val primary = inviteMailbox(account)
            val attendees = event.fields("ATTENDEE")
            require(attendees.size <= 256)
            val addressed = attendees.count { it.address().equals(primary, true) }
            val eligible = method == "REQUEST" && !cancelled && addressed == 1 && !primary.equals(organizer, true)
            val remove = cancelled && method != "PUBLISH" && addressed == 1 && !primary.equals(organizer, true)
            return Invitation(uid, sequence, stamp, title, location, organizer, primary, eligible, cancelled, remove, begin, ends, document)
        }
    }

    fun reply(answer: InviteAnswer, now: Instant): InviteReply {
        require(canRespond && !cancelled)
        val address = requireNotNull(organizer)
        val rows = listOf("BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//leoposta//EN", "METHOD:REPLY",
            "BEGIN:VEVENT", "UID:$uid", "DTSTAMP:" + inviteStamp(now), "SEQUENCE:$sequence",
            "ORGANIZER:mailto:$address", "ATTENDEE;PARTSTAT=" + answer.name + ":mailto:$recipient",
            "END:VEVENT", "END:VCALENDAR")
        return InviteReply(recipient, address, title, answer, fileWire(rows))
    }
}
