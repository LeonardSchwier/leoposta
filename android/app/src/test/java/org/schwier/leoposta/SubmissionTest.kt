package org.schwier.leoposta

import java.util.UUID
import org.junit.Assert.*
import org.junit.Test

class SubmissionTest {
    private val profile = Senders("owner@example.test", "Erika", "alias@example.test")
    private fun draft(
        to: String = "to@example.test", title: String = "Re: Meeting", body: String = "Tuesday",
        folder: String? = "INBOX", uid: Long? = 15, uploads: List<Upload> =
            listOf(Upload("a.txt", byteArrayOf(1, 2)), Upload("b.txt", byteArrayOf(3))),
        cc: String = "cc@example.test", bcc: String = "bcc@example.test",
        parent: String = "<parent@example.test>", refs: String = "<earlier@example.test>",
        rich: Boolean = false, sender: String = ""
    ) = Draft(to, title, body, folder, uid, uploads, false, cc, bcc, parent, refs, rich, sender)

    @Test fun onlyAnExplicitlyReviewedUnchangedMessageCanReuseItsOutboundId() {
        val first = draft().prepareSubmission(null, profile)
        assertTrue(first.draft.uncertain)
        assertEquals(4, first.id.version())
        assertEquals(first.id, first.draft.submission?.id)
        assertEquals("<parent@example.test>", first.draft.messageId)
        assertFalse(requireNotNull(first.draft.submission).toString().contains("owner"))
        assertFalse(first.draft.submission.toString().contains(first.id.toString()))
        assertThrows(IllegalStateException::class.java) { draft().prepareSubmission(first.draft, profile) }
        assertThrows(IllegalStateException::class.java) { first.draft.prepareSubmission(null, profile) }
        val checked = first.draft.withStatus(false)
        val saved = draft().continuing(checked)
        val repeated = draft().prepareSubmission(saved, profile)
        assertEquals(first.id, repeated.id)
        assertNotEquals(first.id, checked.prepareSubmission(null, profile).id)
        assertNotEquals(first.id, draft().prepareSubmission(draft(), profile).id)
    }

    @Test fun changesToAddressesBodyParentOrAttachmentRequireANewId() {
        val reviewed = draft().prepareSubmission(null, profile).draft.withStatus(false)
        val old = requireNotNull(reviewed.submission).id
        val changed = listOf(
            draft(to = "other@example.test"), draft(cc = ""), draft(bcc = ""),
            draft(title = "Other title"), draft(body = "Wednesday"), draft(rich = true),
            draft(sender = "alias@example.test"), draft(folder = "Archive"), draft(uid = 16),
            draft(parent = "<new@example.test>"), draft(refs = ""), draft(uploads = emptyList()),
            draft(uploads = draft().uploads.reversed()),
            draft(uploads = listOf(Upload("a.txt", byteArrayOf(1, 3)), draft().uploads[1])),
            draft(uploads = listOf(Upload("other.txt", byteArrayOf(1, 2)), draft().uploads[1]))
        )
        for (next in changed) {
            assertNull(next.continuing(reviewed).submission)
            assertNotEquals(old, next.prepareSubmission(reviewed, profile).id)
        }
        val renamed = Senders(profile.primary, "Changed")
        assertNotEquals(old, draft().prepareSubmission(reviewed, renamed).id)
        assertThrows(IllegalArgumentException::class.java) {
            draft(sender = "other@example.test").prepareSubmission(reviewed, profile)
        }
    }

    @Test fun onlyACanonicalRandomIdentifierCanBeRestored() {
        val id = UUID.randomUUID()
        assertEquals(id, Submission.restore(id.toString(), profile.primary).id)
        for (text in listOf("1-1-4-1-1", UUID(0, 0).toString(), "bad\r\nX: value", "<parent@example.test>")) {
            assertThrows(IllegalArgumentException::class.java) { Submission.restore(text, profile.primary) }
        }
    }
}
