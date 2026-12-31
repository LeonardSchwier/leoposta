package org.schwier.leoposta

import java.security.MessageDigest
import java.time.Instant
import java.util.Base64
import java.util.Locale
import java.util.UUID
import org.json.JSONArray

private fun replyDigest(vararg fields: String): String {
    val data = fields.joinToString("") { it.length.toString() + ":" + it }
    val digest = MessageDigest.getInstance("SHA-256").digest(data.toByteArray())
    return Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
}

internal fun invitationKey(uid: String, organizer: String?, account: String) =
    replyDigest(uid, organizer.orEmpty().lowercase(Locale.ROOT), account.lowercase(Locale.ROOT))

private fun Invitation.revision() = replyDigest(sequence.toString(), stamp, title, start, end.orEmpty(), location, meeting?.toString().orEmpty())

internal enum class InviteStatus { Pending, Sent, Unfiled }

private fun Invitation.key() = invitationKey(uid, organizer, recipient)

internal data class InviteReceipt(
    val key: String, val attempt: String, val sequence: Int, val stamp: String,
    val answer: InviteAnswer, val status: InviteStatus, val revision: String
) {
    fun matches(event: Invitation) = event.canRespond && event.key() == key && event.revision() == revision

    fun allows(event: Invitation, next: InviteAnswer) =
        event.canRespond && event.key() == key && status != InviteStatus.Pending &&
            (event.sequence > sequence || event.sequence == sequence && event.stamp >= stamp && next != answer)

    override fun toString() = "InviteReceipt(redacted)"
}

internal class InviteHistory(private val read: () -> String?, private val write: (String) -> Unit) {
    companion object {
        const val MAX_BYTES = 131072
        private const val LIMIT = 512
        private val lock = Any()
        private val sending = mutableSetOf<String>()
        private val keyFormat = Regex("[A-Za-z0-9_-]{43}")
    }

    private fun encode(list: List<InviteReceipt>): String {
        val records = JSONArray()
        for (r in list) records.put(JSONArray().put(r.key).put(r.attempt).put(r.sequence)
            .put(r.stamp).put(r.answer.name).put(r.status.name).put(r.revision))
        return JSONArray().put(1).put(records).toString().also { require(it.length <= MAX_BYTES) }
    }

    private fun load(): List<InviteReceipt> {
        val source = read() ?: return emptyList()
        require(source.length in 1..MAX_BYTES && source.all { it.code in 32..126 })
        var depth = 0
        for (c in source) when (c) {
            '[', '{' -> require(++depth <= 3)
            ']', '}' -> require(--depth >= 0)
        }
        val rows = JSONArray(source).getJSONArray(1)
        require(rows.length() <= LIMIT)
        val result = List(rows.length()) { i ->
            val row = rows.getJSONArray(i)
            val receipt = InviteReceipt(row.getString(0), row.getString(1), row.getInt(2), row.getString(3),
                InviteAnswer.valueOf(row.getString(4)), InviteStatus.valueOf(row.getString(5)), row.getString(6))
            require(receipt.key.matches(keyFormat) && receipt.revision.matches(keyFormat) && receipt.sequence >= 0)
            require(UUID.fromString(receipt.attempt).toString() == receipt.attempt)
            require(receipt.stamp.length == 16 && receipt.stamp.endsWith('Z'))
            InviteTime.fromWire(receipt.stamp)
            receipt
        }
        require(encode(result) == source && result.distinctBy { it.attempt }.size == result.size)
        require(result.groupBy { it.key }.values.all { it.size == 1 ||
            (it.size == 2 && it.first().status == InviteStatus.Pending && it.last().status != InviteStatus.Pending) })
        return result
    }

    fun find(event: Invitation): InviteReceipt? = synchronized(lock) {
        val key = event.key()
        load().firstOrNull { it.key == key }
    }

    private fun finish(pending: InviteReceipt, status: InviteStatus?): InviteReceipt? {
        val records = load()
        check(pending.status == InviteStatus.Pending && pending == records.firstOrNull { it.key == pending.key })
        if (status == null) {
            write(encode(records - pending))
            return null
        }
        val done = pending.copy(status = status)
        write(encode(listOf(done) + records.filterNot { it.key == done.key }))
        return done
    }

    fun review(event: Invitation, expected: InviteReceipt, delivered: Boolean) = synchronized(lock) {
        check(expected.matches(event) && expected.key !in sending)
        finish(expected, if (delivered) InviteStatus.Sent else null)
    }

    fun send(
        event: Invitation, choice: InviteAnswer, expected: InviteReceipt?, now: Instant,
        checkActive: () -> Unit, deliver: (InviteReply) -> Boolean
    ): InviteReceipt {
        val reply = event.reply(choice, now)
        checkActive()
        val key = event.key()
        val pending = InviteReceipt(key, UUID.randomUUID().toString(), event.sequence, event.stamp, choice, InviteStatus.Pending, event.revision())
        synchronized(lock) {
            val records = load().toMutableList()
            check(key !in sending && records.firstOrNull { it.key == key } == expected)
            check(expected == null || expected.allows(event, choice))
            if (records.size == LIMIT) {
                val protected = records.filter { it.status == InviteStatus.Pending }.map { it.key }.toSet() + key
                val index = records.indexOfLast { it.key !in protected }
                check(index >= 0)
                records.removeAt(index)
            }
            write(encode(listOf(pending) + records))
            sending.add(key)
        }
        try {
            checkActive()
            val status = if (deliver(reply)) InviteStatus.Sent else InviteStatus.Unfiled
            return synchronized(lock) { checkNotNull(finish(pending, status)) }
        } finally {
            synchronized(lock) { sending.remove(key) }
        }
    }
}
