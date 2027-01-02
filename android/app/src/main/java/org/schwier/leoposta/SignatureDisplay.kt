package org.schwier.leoposta

import javax.mail.internet.AddressException
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeUtility

internal fun signatureMailbox(value: String?): String {
    if (value == null || value.length !in 1..4096) return ""
    val header = MimeUtility.unfold(value)
    if (header.any { it.isISOControl() && it != '\t' }) return ""
    return try {
        val mailbox = InternetAddress.parseHeader(header, true).singleOrNull() ?: return ""
        if (mailbox.isGroup) return ""
        mailbox.validate()
        mailbox.address?.takeIf { it.length <= 254 && validRecipient(it) }.orEmpty()
    } catch (_: AddressException) {
        ""
    } catch (_: IllegalArgumentException) {
        ""
    }
}

internal fun keyMailboxes(validUserIds: List<String>): List<String> = validUserIds.asSequence()
    .take(128).filter { it.length <= 4096 && it.none(Char::isISOControl) }
    .map(::signatureMailbox).filter(String::isNotEmpty).distinctBy { it.lowercase() }.toList()

private const val unsignedHeaders = "Betreff, Datum und Empfänger sind nicht signiert."
internal const val revocationNotice = "Widerruf ungeprüft. Die App verwendet keine Zertifikatssperrlisten."

internal fun PgpResult.signatureNotice(from: String): String {
    val id = signer ?: return "Ohne geprüfte Signatur. Absenderidentität ungeprüft."
    val matched = addresses.firstOrNull { it.equals(from, ignoreCase = true) }
    return buildString {
        when {
            addresses.isEmpty() -> append("Schlüsseladresse unbekannt.")
            from.isEmpty() -> append("Absenderadresse nicht eindeutig. Schlüsseladresse ${addresses.first()}.")
            matched == null -> append("Absenderadresse weicht ab. Schlüsseladresse ${addresses.first()}.")
            else -> append("Adresse stimmt überein mit $matched.")
        }
        append("\nAbsenderidentität ungeprüft. Fingerabdruck unabhängig prüfen.\n$id")
        append("\nDie Signatur umfasst nur den angezeigten Text. $unsignedHeaders")
        append(" Weitere Nachrichtenteile und Anhänge sind nicht erfasst.")
    }
}

internal class CheckedSignature(val content: ByteArray, email: String, issuer: String) {
    private val authority = issuer.takeIf { name ->
        name.length in 1..512 && name.none { it.isISOControl() || it.category == CharCategory.FORMAT }
    }
    override fun toString() = "S/MIME(redacted)"
    val notice = buildString {
        append("Signatur für die Adresse $email geprüft.")
        if (authority != null) append("\nAussteller $authority")
        append("\n$revocationNotice\n$unsignedHeaders")
    }
}
