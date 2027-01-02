package org.schwier.leoposta

import javax.mail.internet.AddressException
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage

private val foldedWhitespace = Regex("""\r?\n[ \t]+""")

private fun parsePeople(field: String): List<DavAddress> {
    if (field.length > 8192) return emptyList()
    val unfolded = field.replace(foldedWhitespace, " ").replace('\t', ' ')
    if (unfolded.any(Char::isISOControl)) return emptyList()
    val result = mutableListOf<DavAddress>()
    try {
        for (address in InternetAddress.parse(unfolded, true)) {
            val members = if (address.isGroup) address.getGroup(true) else arrayOf(address)
            for (member in members) {
                val email = member.address.orEmpty()
                member.validate()
                if (email.length > 254 || !validRecipient(email)) continue
                val name = member.personal.orEmpty()
                if (name.any(Char::isISOControl)) return emptyList()
                result.add(DavAddress(email, name.trim().ifBlank { email }.take(128)))
            }
        }
    } catch (_: AddressException) {
        return emptyList()
    }
    return result
}

internal fun correspondents(message: MimeMessage): List<DavAddress> {
    val result = linkedMapOf<String, DavAddress>()
    for (name in listOf("From", "To", "Cc")) {
        for (field in message.getHeader(name).orEmpty()) {
            for (person in parsePeople(field)) {
                result.putIfAbsent(person.email.lowercase(), person)
                if (result.size == 100) return result.values.toList()
            }
        }
    }
    return result.values.toList()
}

internal fun hasContactAddress(rows: List<DavResource>, email: String) = email.isNotBlank() && rows.any { row ->
    row.document.values("EMAIL").any { it.equals(email, true) }
}
