package org.schwier.leoposta

import com.sun.mail.iap.Response
import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPMessage
import com.sun.mail.imap.IMAPStore
import com.sun.mail.imap.protocol.IMAPResponse
import com.sun.mail.imap.protocol.MessageSet
import javax.mail.Folder
import javax.mail.search.SearchTerm

internal class ServerSearchFolder(source: IMAPFolder) :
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
            result.addAll(getMessagesBySeqNumbers(matches.sortedArray()))
            null
        }
        return result
    }
}

internal fun <T> latestFolderMatches(
    count: Int, checkActive: () -> Unit = {}, find: (Int, Int) -> List<T>
): List<T> {
    val result = ArrayDeque<T>()
    var end = count
    while (end > 0 && result.size < 500) {
        checkActive()
        val start = maxOf(1, end - 499)
        val hits = find(start, end)
        for (hit in hits.asReversed()) {
            result.addFirst(hit)
            if (result.size == 500) break
        }
        end = start - 1
    }
    checkActive()
    return result.toList()
}

internal fun searchFolder(
    account: Account, folder: String, query: SearchTerm, checkActive: () -> Unit = {}
): List<Letter> {
    checkActive()
    return Mail.connect(account).use { store ->
        checkActive()
        val box = ServerSearchFolder(store.getFolder(folder) as IMAPFolder)
        box.open(Folder.READ_ONLY)
        try {
            val messages = latestFolderMatches(box.messageCount, checkActive) { start, end ->
                box.findRange(query, start, end)
            }
            box.requireStable()
            Mail.summaries(box, messages.toTypedArray()).also {
                box.requireStable()
                checkActive()
            }
        } finally {
            box.close(false)
        }
    }
}
