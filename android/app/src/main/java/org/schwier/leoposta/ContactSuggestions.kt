package org.schwier.leoposta

import javax.mail.internet.AddressException
import javax.mail.internet.InternetAddress

private const val SUGGESTION_LIMIT = 8
private const val MAX_MAILBOX_LENGTH = 254

internal class RecipientChoice(val email: String, val name: String) {
    override fun toString() = "RecipientChoice(redacted)"

    fun matches(query: String): Boolean {
        if (email.contains(query, true) || name.startsWith(query, true)) return true
        return name.indices.any { i ->
            (name[i].isWhitespace() || name[i] in ",.-") && name.regionMatches(i + 1, query, 0, query.length, true)
        }
    }
}

internal fun recipientChoices(cards: List<DavDocument>): List<RecipientChoice> {
    val result = mutableListOf<RecipientChoice>()
    val seen = mutableSetOf<String>()
    for (card in cards) {
        if (card.kind != DavKind.Contact) continue
        try {
            if (card.components.size != 1) continue
        } catch (_: IllegalArgumentException) {
            continue
        }
        val name = card.values("FN").singleOrNull()?.trim()
            ?.takeIf { text -> text.length <= 160 && text.none { it.isISOControl() || it.category == CharCategory.FORMAT } }
            .orEmpty()
        for (raw in card.values("EMAIL")) {
            if (raw.any(Char::isISOControl)) continue
            val email = raw.trim()
            if (email.length > MAX_MAILBOX_LENGTH || !validRecipient(email)) continue
            if (seen.add(email.lowercase()) && recipients(email, "", "") != null) {
                result.add(RecipientChoice(email, name))
            }
        }
    }
    return result
}

private fun recipientPrefix(value: String, start: Int): String {
    val prefix = value.take(value.length - value.substring(start).trimStart().length)
    return if (start > 0 && start == prefix.length) "$prefix " else prefix
}

private fun tokenStart(value: String) = maxOf(value.lastIndexOf(','), value.lastIndexOf(';')) + 1

private fun countCompleteAddresses(field: String, used: MutableSet<String>) {
    val entries = try {
        InternetAddress.parseHeader(field.replace(';', ','), false)
    } catch (_: AddressException) {
        return
    }
    for (entry in entries) {
        val address = entry.address ?: continue
        if (!validRecipient(address)) continue
        try {
            entry.validate()
        } catch (_: AddressException) {
            continue
        }
        used.add(address.lowercase())
    }
}

internal fun recipientSuggestions(
    value: String, contacts: List<RecipientChoice>, others: List<String> = emptyList()
): List<RecipientChoice> {
    if (contacts.isEmpty() || value.length > MAX_RECIPIENT_CHARS || value.any(Char::isISOControl)) return emptyList()
    val start = tokenStart(value)
    val query = value.substring(start).trim()
    if (query.isBlank() || query.length > MAX_MAILBOX_LENGTH || validRecipient(query)) return emptyList()
    if (query.any { it in "<>\\\"()[]:" } || ('@' in query && query.any(Char::isWhitespace))) return emptyList()
    val prior = if (start == 0) emptySet() else {
        recipients(value.take(start - 1), "", "")?.addressKeys() ?: return emptyList()
    }
    if (prior.size >= MAX_RECIPIENTS) return emptyList()
    val used = prior.toMutableSet()
    for (field in others) {
        if (field.isBlank()) continue
        if (field.length > MAX_RECIPIENT_CHARS || field.any(Char::isISOControl)) return emptyList()
        countCompleteAddresses(field, used)
    }
    if (used.size > MAX_RECIPIENTS) return emptyList()
    val remaining = MAX_RECIPIENT_CHARS - recipientPrefix(value, start).length
    return contacts.asSequence()
        .filter { it.email.length <= remaining && it.matches(query) }
        .filter {
            val key = it.email.lowercase()
            key !in prior && (used.size < MAX_RECIPIENTS || key in used)
        }
        .take(SUGGESTION_LIMIT)
        .toList()
}

internal fun applyRecipientChoice(
    expected: String, value: String, choice: RecipientChoice, contacts: List<RecipientChoice>,
    others: List<String> = emptyList()
): String? {
    if (expected != value || choice !in recipientSuggestions(value, contacts, others)) return null
    return recipientPrefix(value, tokenStart(value)) + choice.email
}
