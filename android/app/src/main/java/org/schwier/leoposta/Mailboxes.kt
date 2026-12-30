package org.schwier.leoposta

import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPStore
import javax.mail.*
import javax.mail.search.*
import org.schwier.leoposta.Mail.lookup

object Mailboxes {
    private val protected = setOf("Inbox", "All", "Archive", "Drafts", "Flagged", "Junk", "Sent", "Trash")
    private fun IMAPFolder.role(name: String) = attributes.any { it.equals("\\$name", true) }
    private fun IMAPStore.custom(name: String): IMAPFolder {
        val box = getFolder(name) as IMAPFolder
        require(box.exists() && protected.none { box.role(it) || it.equals(box.name, true) })
        return box
    }

    private fun destination(parent: Folder, name: String): Folder {
        require(name.isNotBlank() && name == name.trim() && name.length <= 180)
        require(name.none { it.isISOControl() || it == parent.separator || it == '*' || it == '%' })
        val target = if (parent.fullName.isEmpty()) parent.store.getFolder(name)
            else parent.getFolder(name)
        require(!target.exists())
        return target
    }

    fun create(a: Account, name: String): String = Mail.connect(a).use { store ->
        val root = store.personalNamespaces.firstOrNull() ?: store.defaultFolder
        val target = destination(root, name)
        check(target.create(Folder.HOLDS_MESSAGES))
        target.fullName
    }

    fun rename(a: Account, source: String, name: String): String = Mail.connect(a).use { store ->
        val box = store.custom(source)
        val target = destination(box.parent, name)
        check(box.renameTo(target))
        target.fullName
    }

    fun removeEmpty(a: Account, source: String) = Mail.connect(a).use { store ->
        val box = store.custom(source)
        check(!box.hasNewMessages() && box.messageCount == 0 && box.list().isEmpty())
        check(box.delete(false))
    }

    fun special(a: Account, name: String): String = Mail.connect(a).use { store ->
        val folders = store.defaultFolder.list("*").filterIsInstance<IMAPFolder>()
        (folders.singleOrNull { it.role(name) }
            ?: folders.singleOrNull { it.name.equals(name, true) && protected.none { role -> it.role(role) } }
            ?: throw MessagingException("Unknown special folder")).fullName
    }

    fun seen(a: Account, folder: String, uid: Long, read: Boolean) =
        Mail.opened(a, folder, Folder.READ_WRITE) { it.lookup(uid).setFlag(Flags.Flag.SEEN, read) }

    fun expungeTrash(a: Account, folder: String, uid: Long) {
        require(folder == special(a, "Trash"))
        Mail.opened(a, folder, Folder.READ_WRITE) { box ->
            check((box.store as IMAPStore).hasCapability("UIDPLUS"))
            val message = box.lookup(uid)
            message.setFlag(Flags.Flag.DELETED, true)
            box.expunge(arrayOf(message))
        }
    }

    fun snapshot(a: Account, folder: String, uid: Long) =
        Mail.opened(a, folder, Folder.READ_ONLY) { box -> Mail.plain(box.lookup(uid).mimeStream) }

    fun headers(a: Account, folder: String, uid: Long) =
        Mail.opened(a, folder, Folder.READ_ONLY) { box ->
            box.lookup(uid).allHeaders.toList().take(300).joinToString("\n") { h ->
                h.name + ": " + h.value.take(4096)
            }
        }

    fun find(a: Account, folder: String, query: String): List<Letter> =
        Mail.opened(a, folder, Folder.READ_ONLY) { box ->
            require(query.length in 1..256 && query.none(Char::isISOControl))
            val search = OrTerm(arrayOf(SubjectTerm(query), FromStringTerm(query),
                RecipientStringTerm(Message.RecipientType.TO, query), BodyTerm(query)))
            Mail.summaries(box, box.search(search).takeLast(500).toTypedArray())
        }
}
