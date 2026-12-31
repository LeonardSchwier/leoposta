package org.schwier.leoposta

internal const val MAX_RECIPIENT_CHARS = 8192
internal const val MAX_RECIPIENTS = 100

private val addressPattern = Regex("""[\w.%+\-]+@[\w\-]+(?:\.[\w\-]+)+""")

internal fun validRecipient(value: String) = addressPattern.matches(value)

internal fun replyAddress(from: String): String =
    from.substringAfter('<').substringBefore('>').trim().takeIf(::validRecipient).orEmpty()

internal fun matchesMail(from: String, subject: String, query: String) =
    from.contains(query, ignoreCase = true) || subject.contains(query, ignoreCase = true)

internal fun uploadFits(count: Int, existingBytes: Int, nextBytes: Int) =
    count < 8 && nextBytes <= 1024 * 1024 - existingBytes

internal class Recipients(
    private val to: List<javax.mail.internet.InternetAddress>,
    private val cc: List<javax.mail.internet.InternetAddress>,
    private val bcc: List<javax.mail.internet.InternetAddress>
) {
    fun addressKeys() = (to + cc + bcc).mapTo(mutableSetOf()) { it.address.lowercase() }

    fun restoreBlindCopy(message: javax.mail.internet.MimeMessage) {
        if (bcc.isNotEmpty()) message.setRecipients(javax.mail.Message.RecipientType.BCC, bcc.toTypedArray())
    }

    fun applyTo(message: javax.mail.internet.MimeMessage): Array<javax.mail.internet.InternetAddress> {
        if (to.isNotEmpty()) message.setRecipients(javax.mail.Message.RecipientType.TO, to.toTypedArray())
        if (cc.isNotEmpty()) message.setRecipients(javax.mail.Message.RecipientType.CC, cc.toTypedArray())
        return (to + cc + bcc).toTypedArray()
    }
}

internal fun recipients(to: String, cc: String, bcc: String): Recipients? {
    val seen = mutableSetOf<String>()
    fun parse(value: String): List<javax.mail.internet.InternetAddress> {
        if (value.isBlank()) return emptyList()
        require(value.length <= MAX_RECIPIENT_CHARS && value.none { it.isISOControl() })
        return javax.mail.internet.InternetAddress.parse(value.replace(';', ','), true).filter {
            require(!it.isGroup && validRecipient(it.address))
            it.validate()
            seen.add(it.address.lowercase())
        }
    }
    return try {
        val people = Recipients(parse(to), parse(cc), parse(bcc))
        people.takeIf { seen.isNotEmpty() && seen.size <= MAX_RECIPIENTS }
    } catch (_: javax.mail.internet.AddressException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}

internal fun replyRecipients(letter: Letter, email: String, all: Boolean, profile: Senders = Senders(email)): Pair<String, String> {
    val seen = mutableSetOf(email.lowercase())
    fun add(value: String) = value.split(',').map { it.trim() }
        .filter { validRecipient(it) && seen.add(it.lowercase()) && !profile.owns(it) }
    val sender = replyAddress(letter.from)
    val direct = add(letter.replyTo).ifEmpty { add(sender) }
    val to = if (all || profile.owns(sender)) direct + add(letter.to) else direct
    val copies = if (all) add(letter.cc) else emptyList()
    return to.joinToString(", ") to copies.joinToString(", ")
}

internal class ComposeFields(val to: String, val cc: String, val subject: String, val body: String)

internal fun composeFields(
    email: String, parent: Letter?, original: String, signature: String,
    replyAll: Boolean, forward: Boolean, profile: Senders = Senders(email)
): ComposeFields {
    val intro = if (signature.isBlank()) "" else "\n\n-- \n$signature"
    if (parent == null) return ComposeFields("", "", "", intro)
    val prefix = if (forward) "Fwd:" else "Re:"
    val title = parent.subject.filterNot { it.isISOControl() }
    val subject = if (title.startsWith(prefix, true)) title else "$prefix $title"
    val (to, cc) = if (forward) "" to "" else replyRecipients(parent, email, replyAll, profile)
    val quote = if (forward) {
        "---------- Weitergeleitete Nachricht ----------\nVon: ${parent.from}\nBetreff: $title\n\n$original"
    } else {
        "${parent.from} schrieb:\n" + original.lineSequence().joinToString("\n") { "> $it" }
    }
    return ComposeFields(to, cc, subject, "$intro\n\n$quote")
}
