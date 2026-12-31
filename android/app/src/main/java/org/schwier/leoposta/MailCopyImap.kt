package org.schwier.leoposta

import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPStore
import org.schwier.leoposta.Mail.lookup
import java.time.LocalDate
import java.time.LocalTime
import java.time.ZoneId
import java.util.Date
import javax.mail.Folder
import javax.mail.search.ComparisonTerm
import javax.mail.search.ReceivedDateTerm

internal class MailCopyImap private constructor(
    private val store: IMAPStore,
    private val box: ServerSearchFolder,
    private val zone: ZoneId
) : MailCopySource, AutoCloseable {
    override val validity = box.uidValidity
    override val count = box.messageCount

    override fun verify() {
        box.requireStable()
        check(zone == ZoneId.systemDefault() && box.isOpen && box.uidValidity == validity)
        box.requireStable()
    }

    override fun batch(first: Int, last: Int, since: LocalDate?): List<MailCopyCandidate> {
        require(first in 1..last && last <= count && last - first < 500)
        verify()
        val messages = if (since == null) box.getMessages(first, last).toList() else {
            val noon = since.atTime(LocalTime.NOON).atZone(zone)
            check(noon.toLocalDate() == since)
            box.findRange(ReceivedDateTerm(ComparisonTerm.GE, Date.from(noon.toInstant())), first, last)
        }
        try {
            val rows = Mail.summaries(box, messages.toTypedArray())
            verify()
            check(rows.size == messages.size)
            return rows.mapIndexed { i, row ->
                val message = messages[messages.lastIndex - i]
                check(!message.isExpunged && box.getUID(message) == Mail.checkedUid(validity, row.uid))
                MailCopyCandidate(row, message.size)
            }.also { verify() }
        } finally {
            messages.forEach { (it as com.sun.mail.imap.IMAPMessage).invalidateHeaders() }
        }
    }

    override fun read(uid: Long): ByteArray {
        verify()
        val message = box.lookup(uid)
        return try {
            Mail.raw(message.mimeStream).also { verify() }
        } finally {
            message.invalidateHeaders()
        }
    }

    override fun close() {
        try {
            if (box.isOpen) box.close(false)
        } finally {
            store.close()
        }
    }

    companion object {
        @JvmStatic fun open(account: Account, folder: String): MailCopyImap {
            val zone = ZoneId.systemDefault()
            val connection = Mail.connect(account)
            return try {
                val box = ServerSearchFolder(connection.getFolder(folder) as IMAPFolder)
                box.open(Folder.READ_ONLY)
                MailCopyImap(connection, box, zone).also { it.verify() }
            } catch (e: Exception) {
                connection.close()
                throw e
            }
        }
    }
}
