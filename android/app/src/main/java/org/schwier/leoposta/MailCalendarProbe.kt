package org.schwier.leoposta

import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPMessage
import org.schwier.leoposta.Mail.lookup
import java.util.Locale
import javax.mail.Folder
import javax.mail.Flags
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage

internal class MailOrigin(
    val address: String, val folder: String, validity: Long, uid: Long,
    attributes: List<String>, flags: List<String>
) {
    val letterId = Mail.identity(validity, uid)
    val eligible = flags.none { it.lowercase(Locale.ROOT) in setOf("\$junk", "\\junk", "junk", "\\draft", "\\deleted") } &&
        attributes.none { it.equals("\\Drafts", true) } && folder.length <= 2048 &&
        folder.split('.', '/', '\\').none {
            it.trim().lowercase(Locale.ROOT) in setOf("drafts", "entwürfe", "entwuerfe") ||
                selectContactFolder(folder, it, attributes, true) == null
        }
    fun confirm(account: Account): Boolean {
        if (!eligible || account.email != address) return false
        return try {
            Mail.opened(account, folder, Folder.READ_ONLY) { box ->
                val fresh = from(account, folder, box, box.lookup(letterId))
                fresh.letterId == letterId && fresh.eligible
            }
        } catch (_: Exception) {
            false
        }
    }

    override fun toString() = "MailOrigin(redacted)"

    companion object {
        fun from(account: Account, folder: String, box: IMAPFolder, message: IMAPMessage): MailOrigin {
            val flags = message.flags
            val names = flags.userFlags.toMutableList()
            if (flags.contains(Flags.Flag.DRAFT)) names.add("\\Draft")
            if (flags.contains(Flags.Flag.DELETED)) names.add("\\Deleted")
            return MailOrigin(account.email, folder, box.uidValidity, box.getUID(message), box.attributes.toList(), names)
        }
    }
}

internal class MailOffers(
    val origin: MailOrigin,
    val invitation: Invitation? = null,
    val appointments: List<MailAppointment> = emptyList()
) {
    fun matches(account: Account, folder: String, letter: Letter) =
        account.email == origin.address && folder == origin.folder && letter.uid == origin.letterId
    override fun toString() = "MailOffers(redacted)"
}

private val resultToken = Regex("""(?:^|[\s;])(dmarc|spf|dkim)\s*=\s*([a-z]+)(?:\b|$)""", RegexOption.IGNORE_CASE)

private fun negativeResult(value: String): Boolean {
    if (value.length > 8192) return true
    var spf = false
    var dkim = false
    for (match in resultToken.findAll(value)) {
        val name = match.groupValues[1].lowercase(Locale.ROOT)
        val state = match.groupValues[2].lowercase(Locale.ROOT)
        if (name == "dmarc" && state == "fail") return true
        if (name == "spf" && state == "fail") spf = true
        if (name == "dkim" && state == "pass") dkim = true
    }
    return spf && !dkim
}

private fun MimeMessage.inviteSender(): String {
    val from = requireNotNull(getHeader("From")?.singleOrNull())
    require(from.length <= 4096)
    val parsed = InternetAddress.parseHeader(from, true).single()
    require(!parsed.isGroup)
    return inviteMailbox(parsed.address)
}

internal class MailCalendarProbe(private val origin: MailOrigin?) {
    private var bytes: ByteArray? = null
    private var header: String? = null
    private var calendars = 0

    fun consider(type: String?, data: ByteArray) {
        calendars++
        if (origin?.eligible == true && data.size <= 262144 && calendars == 1) {
            bytes = data
            header = type
        }
    }

    fun found() = calendars != 0

    fun offers(message: MimeMessage, plain: String, html: String): MailOffers? {
        if (origin == null || !origin.eligible || calendars > 1) return null
        return try {
            if (message.isSet(Flags.Flag.DRAFT)) return null
            val results = message.getHeader("Authentication-Results").orEmpty()
            if (results.size > 32 || results.any(::negativeResult)) return null
            val from = message.inviteSender()
            if (found()) {
                val data = requireNotNull(bytes)
                val invitation = Invitation.read(data, inviteMethod(requireNotNull(header), data), from, origin.address)
                MailOffers(origin, invitation)
            } else {
                val id = message.getHeader("Message-ID")?.singleOrNull()?.trim() ?: return null
                if (id.length !in 3..1024 || id.any { it.isISOControl() }) return null
                val sent = message.sentDate?.time ?: return null
                val bulk = message.getHeader("List-Unsubscribe") != null
                val appointments = MailAppointments.extract(message.subject.orEmpty(), plain, html, sent, id, bulk)
                if (appointments.isEmpty()) null else MailOffers(origin, appointments = appointments)
            }
        } catch (_: Exception) {
            null
        }
    }
}
