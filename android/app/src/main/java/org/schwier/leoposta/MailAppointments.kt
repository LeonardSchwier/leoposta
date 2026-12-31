package org.schwier.leoposta

import java.security.MessageDigest
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

internal class MailAppointment(
    val uid: String,
    val title: String,
    val start: String,
    val end: String,
    val allDay: Boolean,
    val location: String,
    val context: String
) {
    override fun toString() = "MailAppointment(redacted)"
}

internal object MailAppointments {
    private val prefixes = listOf("re:", "aw:", "fwd:", "fw:", "wg:")
    private val format = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss", Locale.ROOT)

    private fun title(subject: String): String {
        var value = subject.take(300).trim()
        while (true) {
            val prefix = prefixes.firstOrNull { value.startsWith(it, ignoreCase = true) } ?: break
            value = value.drop(prefix.length).trim()
        }
        return if (value == "(No Subject)") "" else value.take(200)
    }

    private fun StringBuilder.quoted(value: String) {
        append('"')
        for ((i, c) in value.withIndex()) {
            when (c) {
                '"', '\\' -> append('\\').append(c)
                '\b' -> append("\\b")
                '\u000c' -> append("\\f")
                '\n' -> append("\\n")
                '\r' -> append("\\r")
                '\t' -> append("\\t")
                else -> {
                    val unpaired = when {
                        c.isHighSurrogate() -> value.getOrNull(i + 1)?.isLowSurrogate() != true
                        c.isLowSurrogate() -> value.getOrNull(i - 1)?.isHighSurrogate() != true
                        else -> false
                    }
                    if (c < ' ' || unpaired) append("\\u").append(c.code.toString(16).padStart(4, '0'))
                    else append(c)
                }
            }
        }
        append('"')
    }

    fun extract(
        subject: String,
        plain: String,
        html: String,
        messageDate: Long,
        messageId: String,
        bulk: Boolean
    ): List<MailAppointment> {
        if (messageId.length > 4096 || html.length > 1_000_000) return emptyList()
        val markup = if (html.isEmpty()) null else MailBookings.read(html, messageId) ?: return emptyList()
        if (markup != null && markup.bookings.isNotEmpty()) return markup.bookings
        if (bulk) return emptyList()
        val title = title(subject)
        val body = markup?.ownText ?: plain.take(40_000)
        return MailAppointmentDates.find("$title\n$body", messageDate, messageId, title.ifEmpty { "Appointment" })
    }

    fun create(
        messageId: String, title: String, start: LocalDateTime, end: LocalDateTime,
        utc: Boolean, allDay: Boolean = false, location: String = "", context: String = ""
    ): MailAppointment {
        fun stamp(time: LocalDateTime): String {
            val local = format.format(time)
            return when {
                allDay -> local.take(8)
                utc -> local + "Z"
                else -> local
            }
        }
        val from = stamp(start)
        val identity = buildString {
            append('[')
            quoted(messageId)
            append(',')
            quoted(from)
            append(',')
            quoted(title)
            append(']')
        }
        val digest = MessageDigest.getInstance("SHA-256").digest(identity.toByteArray())
        val hash = buildString {
            for (i in 0 until 16) append((digest[i].toInt() and 255).toString(16).padStart(2, '0'))
        }
        return MailAppointment("mail-$hash@leoposta.invalid", title, from, stamp(end), allDay, location, context)
    }
}
