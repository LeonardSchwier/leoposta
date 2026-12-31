package org.schwier.leoposta

import java.util.UUID

internal class Submission(val id: UUID, val from: String) {
    init {
        require(id.version() == 4 && id.variant() == 2 && from.isNotBlank())
    }

    override fun toString() = "Submission(redacted)"

    companion object {
        fun restore(text: String, from: String): Submission {
            require(text.length == 36)
            val id = UUID.fromString(text)
            require(id.toString() == text)
            return Submission(id, from)
        }
    }
}

internal class PreparedSubmission(val draft: Draft, val profile: Senders, val id: UUID) {
    fun send(account: Account, sentFolder: String? = null): Boolean = with(draft) {
        Mail.send(account, to.trim(), subject, body, folder, uid, sentFolder, uploads = uploads,
            cc = cc, bcc = bcc, replyMessageId = messageId, references = references,
            richText = richText, profile = profile, sender = sender, outboundId = id)
    }
}

private fun Draft.sameMessage(other: Draft): Boolean {
    if (to != other.to || cc != other.cc || bcc != other.bcc || sender != other.sender ||
        subject != other.subject || body != other.body || richText != other.richText ||
        folder != other.folder || uid != other.uid || messageId != other.messageId ||
        references != other.references || uploads.size != other.uploads.size) return false
    return uploads.indices.all { i ->
        val file = uploads[i]
        val previous = other.uploads[i]
        file.name == previous.name && file.bytes.contentEquals(previous.bytes)
    }
}

internal fun Draft.continuing(previous: Draft?): Draft {
    check(!uncertain && previous?.uncertain != true)
    val existing = previous?.submission?.takeIf { sameMessage(previous) }
    return withStatus(false, existing)
}

internal fun Draft.prepareSubmission(previous: Draft?, profile: Senders): PreparedSubmission {
    val existing = continuing(previous).submission
    val from = profile.resolve(sender).toString()
    val submission = existing?.takeIf { it.from == from } ?: Submission(UUID.randomUUID(), from)
    return PreparedSubmission(withStatus(true, submission), profile, submission.id)
}
