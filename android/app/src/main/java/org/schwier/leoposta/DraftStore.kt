package org.schwier.leoposta

import android.content.Context
import android.util.AtomicFile
import org.json.JSONArray
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

internal class Draft(
    val to: String, val subject: String, val body: String,
    val folder: String?, val uid: Long?, val uploads: List<Upload>, val uncertain: Boolean,
    val cc: String = "", val bcc: String = "", val messageId: String = "", val references: String = "",
    val richText: Boolean = false, val sender: String = "", val submission: Submission? = null
) {
    fun withStatus(pending: Boolean, outbound: Submission? = submission) =
        Draft(to, subject, body, folder, uid, uploads, pending, cc, bcc, messageId, references, richText, sender, outbound)
}

internal class DraftStore(private val context: Context, private val slot: String = "compose") {
    private fun scope(a: Account, kind: String = slot) = JSONArray().put("leoposta-$kind-v1").put(a.email)
        .put(a.imap).put(a.imapPort).put(a.smtp).put(a.smtpPort).toString().toByteArray()

    internal fun file(a: Account, kind: String = slot): AtomicFile {
        val hash = MessageDigest.getInstance("SHA-256").digest(scope(a, kind))
        return AtomicFile(context.noBackupFilesDir.resolve("draft-" + hash.joinToString("") { "%02x".format(it) }))
    }

    private fun cipher(a: Account, iv: ByteArray? = null, kind: String = slot): Cipher {
        val key = checkNotNull(Vault.keyFor(context, a))
        return Cipher.getInstance("AES/GCM/NoPadding").apply {
            if (iv == null) init(Cipher.ENCRYPT_MODE, key)
            else init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            updateAAD(scope(a, kind))
        }
    }

    private fun row(a: Account, statusOnly: Boolean = false): JSONArray? {
        val target = file(a)
        if (!storedValue(target.baseFile, statusOnly)) return null
        val bytes = target.readFully()
        val decrypt = cipher(a, bytes.copyOfRange(0, 12))
        return JSONArray(decrypt.doFinal(bytes, 12, bytes.size - 12).decodeToString())
    }

    fun deliveryUncertain(a: Account): Boolean? = synchronized(lock) {
        require(slot.startsWith("scheduled-"))
        row(a, statusOnly = true)?.getBoolean(5)
    }

    fun read(a: Account): Draft? = synchronized(lock) {
        val row = row(a) ?: return@synchronized null
        if (row.length() > 12 && Outbox.indexed(context, row.getString(12))) return@synchronized null
        val files = row.getJSONArray(6)
        val submission = if (row.isNull(14)) null else row.getJSONArray(14).let {
            require(it.length() == 2)
            Submission.restore(it.getString(0), it.getString(1))
        }
        Draft(row.getString(0), row.getString(1), row.getString(2),
            if (row.isNull(3)) null else row.getString(3),
            if (row.isNull(4)) null else row.getString(4).toLong(),
            List(files.length()) { i ->
                val pair = files.getJSONArray(i)
                Upload(pair.getString(0), Base64.getDecoder().decode(pair.getString(1)))
            }, row.getBoolean(5), row.optString(7, ""), row.optString(8, ""),
            row.optString(9, ""), row.optString(10, ""), row.optBoolean(11), row.optString(13, ""), submission)
    }

    private fun commit(a: Account, draft: Draft, transfer: String? = null) {
        val files = JSONArray()
        draft.uploads.forEach {
            files.put(JSONArray().put(it.name).put(Base64.getEncoder().encodeToString(it.bytes)))
        }
        val row = JSONArray().put(draft.to).put(draft.subject).put(draft.body)
            .put(draft.folder ?: org.json.JSONObject.NULL).put(draft.uid?.toString() ?: org.json.JSONObject.NULL)
            .put(draft.uncertain).put(files)
            .put(draft.cc).put(draft.bcc).put(draft.messageId).put(draft.references).put(draft.richText)
        row.put(transfer ?: "").put(draft.sender)
        draft.submission?.let { row.put(JSONArray().put(it.id.toString()).put(it.from)) }
        persist(a, slot, row.toString().toByteArray())
    }

    fun senders(a: Account): Senders = synchronized(lock) {
        val target = file(a, "senders")
        if (!storedValue(target.baseFile)) return@synchronized Senders(a.email)
        val bytes = target.readFully()
        val data = cipher(a, bytes.copyOfRange(0, 12), "senders").doFinal(bytes, 12, bytes.size - 12)
        val fields = JSONArray(data.decodeToString())
        Senders(a.email, fields.getString(0), fields.getString(1), fields.getString(2))
    }

    fun setSenders(a: Account, profile: Senders) = synchronized(lock) {
        require(a.email == profile.primary)
        persist(a, "senders", JSONArray().put(profile.name).put(profile.aliases).put(profile.domains).toString().toByteArray())
    }

    private fun text(a: Account, kind: String): String? {
        val target = file(a, kind)
        if (!storedValue(target.baseFile)) return null
        val bytes = target.readFully()
        return cipher(a, bytes.copyOfRange(0, 12), kind)
            .doFinal(bytes, 12, bytes.size - 12).decodeToString()
    }

    fun replies(a: Account) = InviteHistory({
        synchronized(lock) {
            val target = file(a, REPLIES)
            val bytes = try {
                target.openRead().use { PgpText.bounded(it, InviteHistory.MAX_BYTES + 28) }
            } catch (e: java.io.FileNotFoundException) {
                if (storedValue(target.baseFile)) throw e
                return@synchronized null
            }
            require(bytes.size > 28)
            cipher(a, bytes.copyOfRange(0, 12), REPLIES)
                .doFinal(bytes, 12, bytes.size - 12).decodeToString(throwOnInvalidSequence = true)
        }
    }, { value ->
        synchronized(lock) { persist(a, REPLIES, value.toByteArray()) }
    })

    fun deleteReplies(a: Account) = DraftStore(context, REPLIES).delete(a)

    fun signature(a: Account): String = synchronized(lock) { text(a, "signature").orEmpty() }

    fun color(a: Account): AccountColor? = synchronized(lock) {
        text(a, COLOR)?.let { checkNotNull(AccountColor.parse(it)) }
    }

    fun setColor(a: Account, value: AccountColor?) = synchronized(lock) {
        if (value == null) {
            val target = file(a, COLOR)
            target.delete()
            check(!storedValue(target.baseFile))
        } else {
            persist(a, COLOR, value.id.toByteArray())
        }
    }

    fun setSignature(a: Account, text: String) = synchronized(lock) {
        require(text.length <= 8192)
        persist(a, "signature", text.toByteArray())
    }

    fun deleteSignature(a: Account) = synchronized(lock) {
        file(a, "signature").delete()
    }

    private fun persist(a: Account, kind: String, data: ByteArray) {
        val encrypt = cipher(a, kind = kind)
        check(encrypt.iv.size == 12)
        val bytes = encrypt.iv + encrypt.doFinal(data)
        val target = file(a, kind)
        val stream = target.startWrite()
        try {
            stream.write(bytes)
            stream.fd.sync()
            target.finishWrite(stream)
        } catch (e: Exception) {
            target.failWrite(stream)
            throw e
        }
        check(target.readFully().contentEquals(bytes))
    }

    fun stageTransfer(a: Account, draft: Draft, token: String, undo: Boolean) = synchronized(lock) {
        require(slot == "compose" && !draft.uncertain)
        val current = read(a)
        if (undo) check(current == null) else check(current?.uncertain != true)
        commit(a, draft, token)
    }

    fun clearTransfer(a: Account, token: String) = synchronized(lock) {
        check(slot == "compose")
        if (row(a)?.optString(12) == token) delete(a)
    }

    fun save(a: Account, draft: Draft) = synchronized(lock) {
        commit(a, draft.continuing(read(a)))
    }

    fun saveScheduled(a: Account, draft: Draft, compose: Boolean): Draft = synchronized(lock) {
        check(slot.startsWith("scheduled-") && read(a) == null)
        val previous = if (compose) DraftStore(context).read(a) else null
        val queued = draft.continuing(previous)
        commit(a, queued)
        queued
    }

    fun beginSend(a: Account, draft: Draft): PreparedSubmission = synchronized(lock) {
        val prepared = draft.prepareSubmission(read(a), senders(a))
        commit(a, prepared.draft)
        prepared
    }

    fun reconcile(a: Account) = synchronized(lock) {
        val draft = checkNotNull(read(a))
        check(draft.uncertain)
        commit(a, draft.withStatus(false))
    }

    fun delete(a: Account) = synchronized(lock) {
        val target = file(a)
        target.delete()
        check(!storedValue(target.baseFile))
    }

    private companion object {
        const val REPLIES = "invitation-replies"
        const val COLOR = "account-color"
        val lock = Any()
    }
}
