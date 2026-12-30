package org.schwier.leoposta

import javax.mail.internet.InternetAddress

class Senders(val primary: String, val name: String = "", val aliases: String = "", val domains: String = "") {
    private val allowed = domains.lineSequence().map { it.trim().removePrefix("@").lowercase() }
        .filter(String::isNotBlank).toSet()
    private val identities = buildList<InternetAddress> {
        require(validRecipient(primary) && name.length <= 200 && name.none(Char::isISOControl))
        require(aliases.length <= 8192 && domains.length <= 4096 && allowed.all(Provider::validHost))
        add(InternetAddress(primary, name.ifBlank { null }, "UTF-8"))
        for (line in aliases.lines().map(String::trim).filter(String::isNotEmpty)) {
            require(line.none(Char::isISOControl) && size <= 30)
            val alias = InternetAddress(line, true)
            require(validRecipient(alias.address) && alias.personal.orEmpty().none(Char::isISOControl))
            require(none { it.address.equals(alias.address, true) })
            add(alias)
        }
    }
    val addresses get() = identities.map { it.address }

    fun resolve(value: String): InternetAddress {
        if (value.isEmpty()) return identities.first()
        require(validRecipient(value) && value.length <= 254)
        identities.find { it.address.equals(value, true) }?.let { return it }
        require(value.substringAfter('@').lowercase() in allowed)
        return InternetAddress(value, name.ifBlank { null }, "UTF-8")
    }

    fun owns(value: String) = value.isNotBlank() && runCatching { resolve(value) }.isSuccess

    fun forReply(to: String, cc: String): String = sequenceOf(to, cc).flatMap { it.split(',').asSequence() }
        .map(String::trim).filter(String::isNotEmpty).mapNotNull { runCatching { resolve(it).address }.getOrNull() }
        .firstOrNull() ?: primary
}
