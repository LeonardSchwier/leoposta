package org.schwier.leoposta

import javax.mail.Address
import javax.mail.Message
import javax.mail.internet.AddressException
import javax.mail.internet.InternetAddress

internal enum class RuleField(val label: String) {
    FROM("Absenderadresse"), SUBJECT("Betreff"), TO("Empfänger"), CC("Kopie"), FOLDER("Ordner")
}

internal enum class RuleOperator(val label: String) {
    CONTAINS("enthält"), NOT_CONTAINS("enthält nicht"), EQUALS("ist gleich"),
    NOT_EQUALS("ist ungleich"), STARTS_WITH("beginnt mit"), ENDS_WITH("endet mit")
}

internal data class RuleCondition private constructor(
    val field: RuleField, val operator: RuleOperator, val needle: String, val legacyControl: Boolean
) {
    constructor(field: RuleField, operator: RuleOperator, needle: String) : this(field, operator, needle, false)

    init {
        require(needle.length in 1..256 && needle.isNotBlank())
        require(legacyControl == needsLegacyFormat(needle))
        if (legacyControl) require(operator == RuleOperator.CONTAINS && field != RuleField.FOLDER)
    }

    companion object {
        private fun needsLegacyFormat(needle: String) = needle.any { it.isISOControl() && it != '\t' }

        fun fromLegacy(field: RuleField, needle: String): RuleCondition {
            require(field != RuleField.FOLDER)
            return RuleCondition(field, RuleOperator.CONTAINS, needle, needsLegacyFormat(needle))
        }
    }

    private val comparison = needle.lowercase()

    fun matches(headers: RuleHeaders): Boolean {
        val text = headers[field] ?: return false
        return when (operator) {
            RuleOperator.CONTAINS -> text.contains(comparison)
            RuleOperator.NOT_CONTAINS -> !text.contains(comparison)
            RuleOperator.EQUALS -> text == comparison
            RuleOperator.NOT_EQUALS -> text != comparison
            RuleOperator.STARTS_WITH -> text.startsWith(comparison)
            RuleOperator.ENDS_WITH -> text.endsWith(comparison)
        }
    }

    override fun toString() = "RuleCondition(redacted)"
}

internal class RuleHeaders(from: String?, subject: String, to: String?, cc: String?) {
    val from = from?.lowercase()
    private val subject = subject.lowercase()
    val to = to?.lowercase()
    val cc = cc?.lowercase()

    operator fun get(field: RuleField): String? = when (field) {
        RuleField.FROM -> from
        RuleField.SUBJECT -> subject
        RuleField.TO -> to
        RuleField.CC -> cc
        RuleField.FOLDER -> "inbox"
    }

    override fun toString() = "RuleHeaders(redacted)"
}

private fun mailboxes(sender: Boolean, read: () -> Array<out Address>?): String? {
    return try {
        val addresses = read().orEmpty()
        if (addresses.isEmpty()) return if (sender) null else ""
        val fields = ArrayList<String>()
        for (mailbox in addresses) {
            if (mailbox !is InternetAddress || mailbox.isGroup) return null
            val address = mailbox.address ?: return null
            if (address.isBlank() || address.any { it.isISOControl() }) return null
            mailbox.validate()
            if (sender) return address
            fields.add(address)
        }
        fields.joinToString("; ")
    } catch (_: AddressException) {
        null
    } catch (_: IllegalArgumentException) {
        null
    }
}

internal fun ruleHeaders(message: Message) = RuleHeaders(
    mailboxes(true) {
        message.getHeader("From")?.singleOrNull()?.let { InternetAddress.parseHeader(it, true) }
    }, message.subject.orEmpty(),
    mailboxes(false) { message.getRecipients(Message.RecipientType.TO) },
    mailboxes(false) { message.getRecipients(Message.RecipientType.CC) }
)

internal class RuleMail(val uid: Long, val messageId: String, val headers: RuleHeaders) {
    override fun toString() = "RuleMail(redacted)"
}

internal fun List<MailRule>.matchRule(entry: RuleHeaders): MailRule? = firstOrNull { rule ->
    rule.enabled && rule.conditions.isNotEmpty() && rule.conditions.all { it.matches(entry) }
}
