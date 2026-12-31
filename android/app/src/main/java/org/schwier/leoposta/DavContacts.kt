package org.schwier.leoposta

import java.text.Normalizer
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeUtility

internal class DavPair(val keep: Int, val drop: Int, val strong: Boolean)

private fun canonical(value: String) = Normalizer.normalize(value, Normalizer.Form.NFKC)
    .lowercase().trim().replace(Regex("""\s+"""), " ")

internal fun DavDocument.matchesContact(query: String): Boolean {
    val words = canonical(query).split(' ').filter(String::isNotEmpty)
    if (words.isEmpty()) return true
    val details = kind.fields.keys.flatMap(::values).joinToString(" ")
    val text = canonical(details.replace(Regex("""(?<=\d)[ /()\-]+(?=\d)"""), "")) + " " + canonical(details)
    return words.all { it in text }
}

private fun DavDocument.isContactGroup() =
    (values("KIND") + values("X-ADDRESSBOOKSERVER-KIND")).any { it.trim().equals("group", true) } ||
        property("MEMBER").isNotEmpty() || property("X-ADDRESSBOOKSERVER-MEMBER").isNotEmpty()

private fun DavDocument.simpleCard() = writable && kind == DavKind.Contact &&
    lines.first().equals("BEGIN:VCARD", true) && lines.last().equals("END:VCARD", true) &&
    lines.subList(1, lines.lastIndex).none { it.startsWith("BEGIN:", true) || it.startsWith("END:", true) } &&
    values("UID").singleOrNull()?.isNotBlank() == true && !isContactGroup()

internal fun referencedContact(rows: List<DavResource>, source: DavResource): Boolean {
    val uid = source.document.field("UID").trim().lowercase().removePrefix("urn:uuid:")
    if (uid.isBlank()) return true
    return rows.any { row ->
        val card = row.document
        card.isContactGroup() && (card.values("MEMBER") + card.values("X-ADDRESSBOOKSERVER-MEMBER")).any { members ->
            val whole = members.trim().lowercase()
            whole.removePrefix("urn:uuid:") == uid ||
                whole.splitToSequence(',').any { it.trim().removePrefix("urn:uuid:") == uid }
        }
    }
}

internal fun duplicatePairs(cards: List<DavDocument>): List<DavPair> {
    val groups = mutableMapOf<String, MutableList<Int>>()
    val pairs = mutableMapOf<Pair<Int, Int>, Boolean>()
    for ((id, card) in cards.withIndex()) {
        require(card.kind == DavKind.Contact)
        if (card.isContactGroup()) continue
        val name = canonical(card.field("FN"))
        val keys = mutableSetOf<String>()
        val phones = card.values("TEL").map { it.filter(Char::isDigit) }.filter { it.length >= 7 }
        keys.addAll(phones.map { "phone:$it" })
        keys.addAll(card.values("EMAIL").map { canonical(it).removePrefix("mailto:") }.filter { '@' in it }.map { "email:$it" })
        if (name.length >= 2 && name != "–") keys.add("name:$name")
        for (match in keys) {
            val others = groups.getOrPut(match) { mutableListOf() }
            for (other in others) {
                val pair = other to id
                pairs[pair] = pairs[pair] == true || !match.startsWith("name:")
            }
            others.add(id)
            if (pairs.size >= 300) return pairs.entries.take(300).map { DavPair(it.key.first, it.key.second, it.value) }
        }
    }
    return pairs.map { DavPair(it.key.first, it.key.second, it.value) }.sortedByDescending { it.strong }
}

internal fun DavDocument.mergedCard(other: DavDocument): String {
    require(simpleCard() && other.simpleCard())
    require(field("UID").isNotBlank() && field("UID") != other.field("UID"))
    require(field("VERSION") == other.field("VERSION"))
    val additions = mutableListOf<String>()
    val notes = mutableListOf<String>()
    val repeats = setOf("EMAIL", "TEL", "ADR", "URL", "IMPP", "CATEGORIES", "NICKNAME")
    fun identity(line: String) = if (key(line) == "PHOTO") normalizedPhoto(line) else line.trim()
    val present = lines.mapTo(mutableSetOf(), ::identity)
    val seen = (repeats + setOf("ORG", "BDAY", "N", "FN", "NOTE")).associateWith { key ->
        values(key).map(::canonical).toMutableSet()
    }
    for (line in other.lines) {
        val name = key(line)
        if (name in setOf("VERSION", "UID", "PRODID", "REV", "BEGIN", "END") || line.isBlank()) continue
        if (!present.add(identity(line))) continue
        val value = line.substringAfter(':', "")
        if (value.isBlank()) continue
        require('.' !in line.substringBefore(':').substringBefore(';'))
        val normalized = canonical(value)
        val existing = seen[name]
        if (existing != null && !existing.add(normalized)) continue
        if (name == "PHOTO" && field("PHOTO").isNotBlank()) throw IllegalArgumentException()
        if (name == "NOTE" || existing != null && name !in repeats && field(name).isNotBlank()) {
            notes.add(if (name == "NOTE") value else "$name: $value")
        } else {
            additions.add(line)
        }
    }
    var merged = lines
    if (notes.isNotEmpty()) {
        val value = (values("NOTE") + notes.map { it.replace("\\n", "\n") }).distinct().joinToString("\n")
        merged = unfoldDav(render(mapOf("NOTE" to value)))
    }
    return checkedContactUpload(fileWire(merged.dropLast(1) + additions + merged.last()))
}

internal fun mergeContacts(
    login: DavLogin, target: DavResource, source: DavResource, read: () -> List<DavResource>,
    store: (String) -> Unit, remove: () -> Unit
) {
    val keep = Dav.child(login.url, target.href)
    val drop = Dav.child(login.url, source.href)
    require(keep != drop)
    val merged = target.document.mergedCard(source.document)
    val expected = DavDocument(merged, DavKind.Contact)
    require(expected.keepsContactPhotos(target.document) && expected.keepsContactPhotos(source.document))
    val fresh = read()
    if (referencedContact(fresh, source)) throw DavConflict()
    for (resource in listOf(target, source)) {
        val url = Dav.child(login.url, resource.href)
        val current = fresh.singleOrNull { Dav.child(login.url, it.href) == url }
        if (current == null || Dav.strong(resource.etag) != current.etag) throw DavConflict()
    }
    store(merged)
    val stored = read()
    if (referencedContact(stored, source)) throw DavConflict()
    val verified = stored.single { Dav.child(login.url, it.href) == keep }.document
    require(verified.field("UID") == expected.field("UID"))
    for (name in DavKind.Contact.fields.keys) {
        require(verified.values(name).containsAll(expected.values(name)))
    }
    require(verified.keepsContactPhotos(expected))
    remove()
}

internal class DavAddress(val email: String, val name: String) {
    override fun toString() = "DavAddress(redacted)"
}

internal fun suggestedContacts(letters: List<Letter>, query: String, own: String): List<DavAddress> {
    val output = linkedMapOf<String, DavAddress>()
    val lower = query.trim().lowercase()
    for (letter in letters) {
        for (field in listOf(letter.from, letter.to, letter.cc)) {
            if (field.length > 8192) continue
            val addresses = runCatching { InternetAddress.parse(field, true) }.getOrNull() ?: continue
            for (address in addresses) {
                val email = address.address.orEmpty()
                if (email.equals(own, true) || !validRecipient(email)) continue
                val name = runCatching { MimeUtility.decodeText(address.personal.orEmpty()) }.getOrNull().orEmpty()
                    .filterNot(Char::isISOControl).trim().take(128)
                if (lower in email.lowercase() || lower in name.lowercase()) {
                    output.putIfAbsent(email.lowercase(), DavAddress(email, name.ifBlank { email }))
                }
                if (output.size >= 100) return output.values.toList()
            }
        }
    }
    return output.values.toList()
}
internal fun participantFolders(account: Account): List<String> = Mail.connect(account).use { store ->
    val excluded = listOf("junk", "trash", "spam", "papierkorb")
    store.defaultFolder.list("*").filterIsInstance<com.sun.mail.imap.IMAPFolder>()
        .filter { box ->
            box.type and javax.mail.Folder.HOLDS_MESSAGES != 0 &&
                box.name.lowercase() !in excluded &&
                box.attributes.none { it.equals("\\Junk", true) || it.equals("\\Trash", true) }
        }.map { it.fullName }.distinct()
}
