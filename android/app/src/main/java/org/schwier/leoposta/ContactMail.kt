package org.schwier.leoposta

import java.util.PriorityQueue
import java.util.concurrent.CancellationException

internal fun canOpenContactMail(page: Page, expected: Account, current: Account?, working: Boolean) =
    expected == current && !working && (page == Page.Inbox || page == Page.Reader || page == Page.Folders)

internal data class ContactMailHit(val folder: String, val letter: Letter) {
    override fun toString() = "ContactMailHit(redacted)"
}

internal data class ContactFolder(val name: String, val virtual: Boolean) {
    override fun toString() = "ContactFolder(redacted)"
}

internal data class ContactMailResult(val hits: List<ContactMailHit>, val total: Int, val failed: List<String>) {
    override fun toString() = "ContactMailResult(redacted)"
}

internal fun contactAddresses(doc: DavDocument): List<String> =
    doc.values("EMAIL").asSequence().map { it.trim() }
        .filter { it.length <= 254 && validRecipient(it) }
        .distinctBy { it.lowercase() }.take(10).toList()

internal fun exactContact(wanted: Set<String>, addresses: List<String>): Boolean =
    addresses.any { address -> wanted.any { it.equals(address, ignoreCase = true) } }

private val excludedNames = setOf("junk", "junk mail", "junk e-mail", "junk-email", "spam", "trash",
    "papierkorb", "deleted items", "deleted messages", "gelöschte elemente", "gelöschte nachrichten")
private val virtualNames = setOf("all", "all mail", "alle nachrichten", "flagged", "markiert", "important", "wichtig")
private val excludedTags = setOf("\\noselect", "\\nonexistent", "\\junk", "\\trash")
private val virtualTags = setOf("\\all", "\\flagged", "\\important")

internal fun selectContactFolder(name: String, leaf: String, attributes: List<String>, selectable: Boolean): ContactFolder? {
    val tags = attributes.map { it.lowercase() }
    val names = listOf(name, leaf).map { it.trim().lowercase() }
    if (!selectable || tags.any { it in excludedTags } || names.any { it in excludedNames }) return null
    return ContactFolder(name, tags.any { it in virtualTags } || names.any { it in virtualNames })
}

private val newest = compareByDescending<ContactMailHit> { it.letter.date }
    .thenBy { it.folder }.thenByDescending { it.letter.uid }

private const val MAX_TRACKED_IDS = 50_000
private const val MAX_ID_CHARS = 8192
private const val MAX_TRACKED_CHARS = 2 * 1024 * 1024

private class ContactMatches {
    val hits = PriorityQueue(newest.reversed())
    var total = 0

    fun retain(hit: ContactMailHit) {
        hits.add(hit)
        if (hits.size > 100) hits.poll()
    }
}

internal fun collectContactMail(
    folders: List<ContactFolder>,
    active: () -> Unit,
    search: (ContactFolder, (Letter) -> Unit) -> Unit
): ContactMailResult {
    val matches = ContactMatches()
    val seen = mutableSetOf<String>()
    var tracking = folders.any { it.virtual }
    var characters = 0
    val failed = mutableListOf<String>()
    for (folder in folders.sortedBy { it.virtual }) {
        active()
        if (folder.virtual && !tracking) {
            failed.add(folder.name)
            continue
        }
        val staged = ContactMatches()
        val ids = mutableSetOf<String>()
        var complete = tracking
        var length = characters
        try {
            search(folder) { letter ->
                active()
                val id = letter.messageId
                if (complete && id.isNotBlank()) {
                    if (id in seen || id in ids) {
                        if (folder.virtual) return@search
                    } else if (id.length > MAX_ID_CHARS || seen.size + ids.size >= MAX_TRACKED_IDS ||
                        id.length > MAX_TRACKED_CHARS - length) {
                        check(!folder.virtual)
                        complete = false
                    } else {
                        ids.add(id)
                        length += id.length
                    }
                }
                staged.total++
                staged.retain(ContactMailHit(folder.name, letter))
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            failed.add(folder.name)
            continue
        }
        tracking = complete
        if (tracking) {
            seen.addAll(ids)
            characters = length
        } else seen.clear()
        matches.total += staged.total
        staged.hits.forEach(matches::retain)
    }
    active()
    return ContactMailResult(matches.hits.sortedWith(newest), matches.total, failed)
}
