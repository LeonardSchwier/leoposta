package org.schwier.leoposta

import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPMessage
import com.sun.mail.imap.IMAPStore
import org.jsoup.Jsoup
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.io.OutputStream
import javax.activation.DataHandler
import javax.mail.internet.MimeBodyPart
import javax.mail.internet.MimeMultipart
import javax.mail.util.ByteArrayDataSource
import java.util.Properties
import java.util.UUID
import javax.mail.FetchProfile
import javax.mail.Flags
import javax.mail.Folder
import javax.mail.Message
import javax.mail.MessagingException
import javax.mail.Multipart
import javax.mail.Part
import javax.mail.Session
import javax.mail.UIDFolder
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage

data class Account @JvmOverloads constructor(
    val email: String,
    val password: String,
    val imap: String,
    val smtp: String,
    val imapPort: Int = 993,
    val smtpPort: Int = 465,
    val imapTls: Boolean = true,
    val smtpTls: Boolean = true
) {
    val incomingProtocol get() = if (imapTls) "imaps" else "imap"
    val outgoingProtocol get() = if (smtpTls) "smtps" else "smtp"
    override fun toString() = "Account(redacted)"
}

data class Letter(
    val uid: Long,
    val from: String,
    val subject: String,
    val date: Long,
    val read: Boolean,
    val starred: Boolean,
    val replyTo: String = from,
    val to: String = "",
    val cc: String = "",
    val messageId: String = "",
    val references: String = ""
) {
    override fun toString() = "Letter(redacted)"
}

data class Attachment(val index: Int, val name: String, val size: Int)

data class Upload(val name: String, val bytes: ByteArray) {
    override fun toString() = "Upload(redacted)"
}

internal class ParsedMail(val text: String, val files: List<Upload>, val html: String,
                          val headers: String, val from: String, val inlineIds: Map<String, Int> = emptyMap(),
                          val people: List<DavAddress> = emptyList(), val offers: MailOffers? = null,
                          val quoteHtml: String = "")

object Mail {
    private const val MAX_BYTES = 2 * 1024 * 1024
    private const val MAX_UPLOAD = 1024 * 1024

    internal fun settings(protocol: String) = Properties().apply {
        val prefix = "mail.$protocol."
        require(protocol in setOf("imaps", "imap", "smtps", "smtp"))
        val implicit = protocol.endsWith("s")
        setProperty(prefix + "ssl.enable", implicit.toString())
        if (!implicit) {
            setProperty(prefix + "starttls.enable", "true")
            setProperty(prefix + "starttls.required", "true")
        }
        setProperty(prefix + "ssl.checkserveridentity", "true")
        setProperty(prefix + "connectiontimeout", "15000")
        setProperty(prefix + "timeout", "60000")
        setProperty(prefix + "writetimeout", "30000")
        setProperty(prefix + "auth", "true")
        setProperty(prefix + "throwsearchexception", "true")
        setProperty(prefix + "peek", "true")
    }

    fun connect(a: Account, monitor: Boolean = false): IMAPStore {
        val options = settings(a.incomingProtocol)
        if (monitor) options.setProperty("mail.${a.incomingProtocol}.timeout", "1560000")
        val store = Session.getInstance(options).getStore(a.incomingProtocol) as IMAPStore
        store.connect(a.imap, a.imapPort, a.email, a.password)
        return store
    }

    fun folders(a: Account): List<String> = connect(a).use { store ->
        store.defaultFolder.list("*")
            .filter { it.type and Folder.HOLDS_MESSAGES != 0 }
            .map { it.fullName }
    }

    internal inline fun <T> opened(a: Account, folder: String, mode: Int, action: (IMAPFolder) -> T): T =
        connect(a).use { store ->
            val box = store.getFolder(folder) as IMAPFolder
            box.open(mode)
            try {
                action(box)
            } finally {
                box.close(false)
            }
        }

    @JvmOverloads fun list(a: Account, folder: String, limit: Int = 100, oldest: Boolean = false): List<Letter> =
        headers(a, folder, limit, oldest).page(limit, oldest)

    internal fun headers(a: Account, folder: String, limit: Int, oldest: Boolean): FolderHeaders =
        opened(a, folder, Folder.READ_ONLY) { box ->
            val count = box.messageCount
            val window = FolderHeaders.read(count, limit, oldest) { range ->
                summaries(box, box.getMessages(range.first, range.last))
            }
            if (box.messageCount != count) throw javax.mail.MessageRemovedException()
            window
        }

    internal fun ruleBatch(box: IMAPFolder, messages: Array<Message>): List<RuleMail> {
        if (messages.isEmpty()) return emptyList()
        box.fetch(messages, FetchProfile().apply {
            add(FetchProfile.Item.ENVELOPE)
            add("From")
            add(UIDFolder.FetchProfileItem.UID)
        })
        return messages.filterNot { it.isExpunged }.map { message ->
            RuleMail(identity(box.uidValidity, box.getUID(message)),
                (message as MimeMessage).messageID.orEmpty(), ruleHeaders(message))
        }
    }

    internal fun summaries(box: IMAPFolder, messages: Array<Message>): List<Letter> {
        if (messages.isEmpty()) return emptyList()
        box.fetch(messages, FetchProfile().apply {
            add(FetchProfile.Item.ENVELOPE)
            add("References")
            add("In-Reply-To")
            add(FetchProfile.Item.FLAGS)
            add(UIDFolder.FetchProfileItem.UID)
        })
        return messages.reversed().filterNot { it.isExpunged }.map { message ->
            Letter(
                identity(box.uidValidity, box.getUID(message)),
                message.from?.firstOrNull()?.toString().orEmpty(),
                message.subject.orEmpty(),
                message.sentDate?.time ?: 0L,
                message.isSet(Flags.Flag.SEEN),
                message.isSet(Flags.Flag.FLAGGED),
                mailboxAddresses(message.replyTo),
                mailboxAddresses(message.getRecipients(Message.RecipientType.TO)),
                mailboxAddresses(message.getRecipients(Message.RecipientType.CC)),
                (message as MimeMessage).messageID.orEmpty(),
                (message.getHeader("References", " ") ?: message.getHeader("In-Reply-To", " ")).orEmpty()
            )
        }
    }

    private fun mailboxAddresses(people: Array<out javax.mail.Address>?) =
        people.orEmpty().filterIsInstance<InternetAddress>().mapNotNull { it.address }
            .filter(::validRecipient).joinToString(", ")

    fun forwardFiles(a: Account, folder: String, uid: Long) =
        opened(a, folder, Folder.READ_ONLY) { box ->
            parse(box.lookup(uid).mimeStream).files.also { files ->
                require(files.size <= 8 && files.sumOf { it.bytes.size } <= MAX_UPLOAD)
            }
        }

    internal fun identity(validity: Long, uid: Long): Long {
        require(validity in 1..0xffffffffL)
        require(uid in 1..0xffffffffL)
        return (validity shl 32) or uid
    }

    internal fun checkedUid(validity: Long, key: Long): Long {
        val uid = key and 0xffffffffL
        if (validity <= 0 || validity != key ushr 32 || uid == 0L) {
            throw javax.mail.MessageRemovedException("Mailbox changed")
        }
        return uid
    }

    internal fun IMAPFolder.lookup(uid: Long): IMAPMessage {
        return getMessageByUID(checkedUid(uidValidity, uid)) as? IMAPMessage
            ?: throw javax.mail.MessageRemovedException("Missing message")
    }

    fun read(a: Account, folder: String, uid: Long): String = opened(a, folder, Folder.READ_WRITE) { box ->
        val message = box.lookup(uid)
        val text = plain(message.mimeStream)
        message.setFlag(Flags.Flag.SEEN, true)
        text
    }

    private fun bounded(stream: InputStream, limit: Int): ByteArray {
        val bytes = ByteArrayOutputStream()
        stream.use {
            val buffer = ByteArray(8192)
            while (true) {
                val count = it.read(buffer)
                if (count < 0) break
                if (bytes.size() + count > limit) throw MessagingException("Size limit exceeded")
                bytes.write(buffer, 0, count)
            }
        }
        return bytes.toByteArray()
    }

    private fun safeName(name: String): String = name.substringAfterLast('/').substringAfterLast('\\')
        .filterNot { it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' || it == '"' }
        .trim().trimStart('.').take(120).ifBlank { "attachment.bin" }

    fun upload(name: String, input: InputStream) = Upload(safeName(name), bounded(input, MAX_UPLOAD))

    fun attachments(a: Account, folder: String, uid: Long): List<Attachment> =
        opened(a, folder, Folder.READ_ONLY) { box ->
            parse(box.lookup(uid).mimeStream).files.mapIndexed { index, file ->
                Attachment(index, file.name, file.bytes.size)
            }
        }

    fun download(a: Account, folder: String, uid: Long, index: Int, output: OutputStream) {
        val files = opened(a, folder, Folder.READ_ONLY) { box -> parse(box.lookup(uid).mimeStream).files }
        writeFile(files, index, output)
    }

    internal fun writeFile(files: List<Upload>, index: Int, output: OutputStream) {
        require(index in files.indices)
        output.write(files[index].bytes)
    }

    internal fun raw(stream: InputStream) = bounded(stream, MAX_BYTES)

    internal fun plain(stream: InputStream) = parse(stream).text

    internal fun parse(stream: InputStream): ParsedMail = parse(stream, null)

    internal fun parse(stream: InputStream, source: MailOrigin?): ParsedMail {
        val calendar = MailCalendarProbe(source)
        val message = MimeMessage(Session.getInstance(Properties()), bounded(stream, MAX_BYTES).inputStream())
        val files = mutableListOf<Upload>()
        val inlineIds = mutableMapOf<String, Int>()
        var available = MAX_BYTES
        var text: String? = null
        var remaining = 64
        var html: String? = null
        var plainGroup: Multipart? = null
        var htmlGroup: Multipart? = null
        var unambiguous = true
        fun extract(part: Part, depth: Int, group: Multipart? = null, quotable: Boolean = true) {
            if (depth > 8 || --remaining < 0) throw MessagingException("Complex message")
            if (depth == 0 && (part.isMimeType("application/pkcs7-mime") || part.isMimeType("application/x-pkcs7-mime"))) {
                text = Smime.entity(part.contentType, bounded(part.inputStream, MAX_BYTES))
                return
            }
            val cid = if (part.isMimeType("image/*")) part.getHeader("Content-ID")?.singleOrNull()
                ?.trim()?.removeSurrounding("<", ">")?.takeIf { it.length in 1..256 && it.none(Char::isISOControl) } else null
            val filename = part.fileName
            val attachment = Part.ATTACHMENT.equals(part.disposition, true) || filename != null || cid != null
            val scheduling = part.isMimeType("text/calendar") || filename?.endsWith(".ics", true) == true
            if (attachment || scheduling) {
                if (cid != null) inlineIds.putIfAbsent(cid, files.size)
                val data = bounded(part.inputStream, available)
                available -= data.size
                if (scheduling) calendar.consider(part.getHeader("Content-Type")?.singleOrNull(), data)
                if (attachment) files.add(Upload(safeName(filename.orEmpty()), data))
                return
            }
            if (part.isMimeType("text/plain")) {
                if (!quotable || text != null) unambiguous = false
                if (text == null) {
                    plainGroup = group
                    text = part.content as? String
                    if (text == null) unambiguous = false
                }
            }
            if (part.isMimeType("text/html")) {
                if (!quotable || html != null) unambiguous = false
                if (html == null) {
                    htmlGroup = group
                    html = part.content as? String
                    if (html == null) unambiguous = false
                }
            }
            if (!part.isMimeType("multipart/*")) return
            val parts = part.content as Multipart
            if (parts.count > remaining) throw MessagingException("Too many parts")
            val alternatives = parts.takeIf { part.isMimeType("multipart/alternative") }
            val supported = quotable && (alternatives != null || part.isMimeType("multipart/mixed"))
            for (index in 0 until parts.count) {
                extract(parts.getBodyPart(index), depth + 1, alternatives, supported)
            }
        }
        extract(message, 0)
        val body = text ?: html?.let { Jsoup.parse(it).text() }
            ?: (if (calendar.found()) "Kalenderdatei" else if (files.isNotEmpty()) "" else null)
            ?: throw MessagingException("No readable text")
        val headers = message.allHeaderLines.toList().take(300).joinToString("\r\n") { it.take(4096) }
        val from = signatureMailbox(message.getHeader("From")?.singleOrNull())
        val offers = calendar.offers(message, text.orEmpty(), html.orEmpty())
        val sameBody = text == null || (plainGroup != null && plainGroup === htmlGroup)
        val quoteHtml = if (unambiguous && sameBody) html.orEmpty() else ""
        return ParsedMail(body, files, html.orEmpty(), headers, from, inlineIds, correspondents(message), offers, quoteHtml)
    }

    internal fun setBody(message: MimeMessage, body: String, uploads: List<Upload>, richText: Boolean = false) {
        require(uploads.size <= 8 && uploads.sumOf { it.bytes.size.toLong() } <= MAX_UPLOAD)
        val formatted = richText && !body.trimStart().startsWith("-----BEGIN PGP") &&
            !(body.contains("S/MIME", true) && Smime.protectedBody(body))
        val alternatives = if (formatted) MimeMultipart("alternative").apply {
            addBodyPart(MimeBodyPart().apply { setText(RichText.plain(body), "UTF-8") })
            addBodyPart(MimeBodyPart().apply { setText(RichText.html(body), "UTF-8", "html") })
        } else null
        if (uploads.isEmpty()) {
            if (alternatives == null) message.setText(body, "UTF-8") else message.setContent(alternatives)
            return
        }
        val mixed = MimeMultipart("mixed")
        mixed.addBodyPart(MimeBodyPart().apply {
            if (alternatives == null) setText(body, "UTF-8") else setContent(alternatives)
        })
        for (file in uploads) {
            mixed.addBodyPart(MimeBodyPart().apply {
                dataHandler = DataHandler(ByteArrayDataSource(file.bytes, "application/octet-stream"))
                disposition = Part.ATTACHMENT
                fileName = safeName(file.name)
            })
        }
        message.setContent(mixed)
    }

    private val messageId = Regex("""<[^<>\s@]{1,250}@[^<>\s@]{1,250}>""")

    internal fun threadIds(references: String, parent: String): List<String> {
        val id = messageId.matchEntire(parent.trim())?.value ?: return emptyList()
        val history = messageId.findAll(references.take(8192)).map { it.value }.toList()
        return history.takeLast(20) + id
    }

    private fun copySent(a: Account, message: MimeMessage, sentFolder: String?, checkActive: () -> Unit) {
        connect(a).use { store ->
            checkActive()
            val sent = if (sentFolder != null) store.getFolder(sentFolder) else {
                val folders = store.defaultFolder.list("*").filterIsInstance<IMAPFolder>()
                folders.firstOrNull { box -> box.attributes.any { it.equals("\\Sent", true) } }
                    ?: folders.firstOrNull { it.name.equals("Sent", true) }
                    ?: throw MessagingException("Missing Sent folder")
            }
            message.setFlag(Flags.Flag.SEEN, true)
            checkActive()
            sent.appendMessages(arrayOf(message))
        }
    }

    @JvmOverloads
    fun send(
        a: Account,
        to: String,
        subject: String,
        body: String,
        replyFolder: String? = null,
        replyUid: Long? = null,
        sentFolder: String? = null,
        uploads: List<Upload> = emptyList(),
        cc: String = "",
        bcc: String = "",
        replyMessageId: String? = null,
        references: String = "",
        richText: Boolean = false,
        profile: Senders = Senders(a.email),
        sender: String = "",
        outboundId: UUID = UUID.randomUUID()
    ): Boolean {
        require(listOf(a.email, to, subject).none { '\r' in it || '\n' in it })
        require((replyFolder == null) == (replyUid == null))
        require(profile.primary == a.email)
        val identity = profile.resolve(sender)
        if (body.trimStart().startsWith("-----BEGIN PGP") || body.contains("BEGIN S/MIME", true))
            require(identity.address == a.email)
        val people = requireNotNull(recipients(to, cc, bcc))
        val ids = if (replyMessageId != null) {
            threadIds(references, replyMessageId)
        } else if (replyFolder != null && replyUid != null) {
            opened(a, replyFolder, Folder.READ_ONLY) { box ->
                val parent = box.lookup(replyUid)
                val refs = parent.getHeader("References", " ") ?: parent.getHeader("In-Reply-To", " ")
                threadIds(refs.orEmpty(), parent.messageID.orEmpty())
            }
        } else emptyList()
        val session = Session.getInstance(settings(a.outgoingProtocol))
        require(outboundId.version() == 4 && outboundId.variant() == 2)
        val message = object : MimeMessage(session) {
            override fun updateMessageID() {
                setHeader("Message-ID", "<$outboundId@leoposta.invalid>")
            }
        }.apply {
            setFrom(identity)

            setSubject(subject, "UTF-8")
            if (body.contains("S/MIME", true) && Smime.protectedBody(body)) {
                require(cc.isBlank() && bcc.isBlank() && uploads.isEmpty())
                Smime.applyTo(this, body, a.email, listOf(to.trim()))
            } else setBody(this, body, uploads, richText)
            if (ids.isNotEmpty()) {
                setHeader("In-Reply-To", ids.last())
                setHeader("References", ids.joinToString("\r\n "))
            }
        }
        return deliver(a, session, message, people, sentFolder) {}
    }

    internal fun invitationMessage(session: Session, a: Account, reply: InviteReply): MimeMessage {
        require(reply.from == a.email && !reply.to.equals(a.email, true))
        require(reply.title == inviteLabel(reply.title, 300))
        val alternative = MimeMultipart("alternative")
        alternative.addBodyPart(MimeBodyPart().apply {
            setText(reply.answer.subject + ": " + reply.title, "UTF-8")
        })
        alternative.addBodyPart(MimeBodyPart().apply {
            val type = "text/calendar; charset=UTF-8; method=REPLY"
            dataHandler = DataHandler(ByteArrayDataSource(reply.calendar.toByteArray(), type))
            setHeader("Content-Type", type)
            setHeader("Content-Transfer-Encoding", "base64")
        })
        return MimeMessage(session).apply {
            setFrom(InternetAddress(inviteMailbox(a.email), true))
            setRecipient(Message.RecipientType.TO, InternetAddress(inviteMailbox(reply.to), true))
            setSubject(reply.answer.subject + ": " + reply.title, "UTF-8")
            setContent(alternative)
            saveChanges()
        }
    }

    @JvmName("sendInvitation")
    internal fun sendInvitation(a: Account, reply: InviteReply, checkActive: () -> Unit): Boolean {
        val session = Session.getInstance(settings(a.outgoingProtocol))
        val message = invitationMessage(session, a, reply)
        return deliver(a, session, message, requireNotNull(recipients(reply.to, "", "")), null, checkActive)
    }

    private fun deliver(
        a: Account, session: Session, message: MimeMessage, people: Recipients, sentFolder: String?, checkActive: () -> Unit
    ): Boolean {
        val envelope = people.applyTo(message)
        message.saveChanges()
        checkActive()
        val transport = session.getTransport(a.outgoingProtocol)
        try {
            transport.connect(a.smtp, a.smtpPort, a.email, a.password)
            checkActive()
            transport.sendMessage(message, envelope)
        } finally {
            try {
                transport.close()
            } catch (_: MessagingException) {
            }
        }
        return try {
            checkActive()
            people.restoreBlindCopy(message)
            copySent(a, message, sentFolder, checkActive)
            true
        } catch (_: Exception) {
            false
        }
    }

    fun flag(a: Account, folder: String, uid: Long, starred: Boolean) {
        opened(a, folder, Folder.READ_WRITE) { box ->
            box.lookup(uid).setFlag(Flags.Flag.FLAGGED, starred)
        }
    }

    fun move(a: Account, folder: String, uid: Long, target: String) {
        require(folder != target)
        opened(a, folder, Folder.READ_WRITE) { box ->
            box.moveMessages(arrayOf(box.lookup(uid)), box.store.getFolder(target))
        }
    }
}
