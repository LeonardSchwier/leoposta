package org.schwier.leoposta

import com.sun.mail.iap.Response
import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPMessage
import com.sun.mail.imap.IMAPStore
import com.sun.mail.imap.protocol.IMAPResponse
import com.sun.mail.imap.protocol.MessageSet
import javax.mail.FetchProfile
import javax.mail.Folder
import javax.mail.Message
import javax.mail.internet.InternetAddress
import javax.mail.search.FromStringTerm
import javax.mail.search.OrTerm
import javax.mail.search.RecipientStringTerm
import javax.mail.search.SearchTerm

private val participantTypes = listOf(Message.RecipientType.TO, Message.RecipientType.CC, Message.RecipientType.BCC)

private fun Message.contactParticipants(): List<String> = buildList {
    fun include(values: Array<out javax.mail.Address>?) {
        for (person in values.orEmpty().filterIsInstance<InternetAddress>()) {
            if (person.isGroup) person.getGroup(true).orEmpty().mapNotNullTo(this) { it.address }
            else person.address?.let(::add)
        }
    }
    include(from)
    participantTypes.forEach { include(getRecipients(it)) }
}

internal fun consumeContactBatch(messages: List<IMAPMessage>, consume: (List<Message>) -> Unit) {
    try {
        require(messages.size in 1..100)
        consume(messages)
    } finally {
        messages.forEach { it.invalidateHeaders() }
    }
}

private class ContactSearchFolder(source: IMAPFolder) :
    IMAPFolder(source.fullName, source.separator, source.store as IMAPStore, null) {
    @Volatile private var renumbered = false

    override fun handleResponse(response: Response) {
        if (response is IMAPResponse && (response.keyEquals("EXPUNGE") || response.keyEquals("VANISHED"))) {
            renumbered = true
        }
        super.handleResponse(response)
    }

    fun requireStable() = check(!renumbered)

    fun findRange(query: SearchTerm, first: Int, last: Int): List<IMAPMessage> {
        require(first > 0 && last >= first && last - first < 500)
        val result = mutableListOf<IMAPMessage>()
        doCommand { protocol ->
            requireStable()
            val matches = protocol.search(arrayOf(MessageSet(first, last)), query)
            requireStable()
            check(matches.size <= last - first + 1 && matches.all { it in first..last })
            check(matches.toSet().size == matches.size)
            result.addAll(getMessagesBySeqNumbers(matches))
            null
        }
        return result
    }
}

internal fun <T> scanContactRanges(
    count: Int,
    active: () -> Unit,
    find: (Int, Int) -> List<T>,
    consume: (List<T>) -> Unit
) {
    var remaining = 50_000
    var end = count
    while (end > 0) {
        active()
        val start = maxOf(1, end - 499)
        val found = find(start, end)
        remaining -= found.size
        check(remaining >= 0)
        for (batch in found.chunked(100)) {
            active()
            consume(batch)
        }
        end = start - 1
    }
}

private fun ContactSearchFolder.findContactMail(
    query: SearchTerm,
    addresses: Set<String>,
    active: () -> Unit,
    accept: (Letter) -> Unit
) {
    open(Folder.READ_ONLY)
    try {
        active()
        val profile = FetchProfile().apply { add(FetchProfile.Item.ENVELOPE) }
        scanContactRanges(messageCount, active, { start, end -> findRange(query, start, end) }) { messages ->
            consumeContactBatch(messages) { batch ->
                fetch(batch.toTypedArray(), profile)
                requireStable()
                active()
                val exact = batch.filter { !it.isExpunged && exactContact(addresses, it.contactParticipants()) }
                Mail.summaries(this, exact.toTypedArray()).forEach(accept)
                requireStable()
            }
        }
    } finally {
        close(false)
    }
}

internal fun contactMail(a: Account, addresses: List<String>, active: () -> Unit): ContactMailResult {
    require(addresses.size in 1..10 && addresses.all { it.length <= 254 && validRecipient(it) })
    active()
    val wanted = addresses.toSet()
    val query = OrTerm(wanted.flatMap { value ->
        listOf<SearchTerm>(FromStringTerm(value)) + participantTypes.map { RecipientStringTerm(it, value) }
    }.toTypedArray())
    return Mail.connect(a).use { store ->
        active()
        val folders = store.defaultFolder.list("*").filterIsInstance<IMAPFolder>().mapNotNull { box ->
            active()
            selectContactFolder(box.fullName, box.name, box.attributes.toList(), box.type and Folder.HOLDS_MESSAGES != 0)
        }
        collectContactMail(folders, active) { folder, accept ->
            val box = ContactSearchFolder(store.getFolder(folder.name) as IMAPFolder)
            box.findContactMail(query, wanted, active, accept)
        }
    }
}
