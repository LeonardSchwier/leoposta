package org.schwier.leoposta

import android.content.Context
import android.util.AtomicFile
import java.security.MessageDigest
import java.util.concurrent.CancellationException
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.mail.Flags
import javax.mail.Folder
import javax.mail.MessageRemovedException
import org.json.JSONArray
import org.schwier.leoposta.Mail.lookup

internal data class FlagEdit(val folder: String, val uid: Long, val change: InboxChange) {
    val seen = change == InboxChange.Read || change == InboxChange.Unread
    val enabled = change == InboxChange.Read || change == InboxChange.Star

    init {
        require(folder.isNotBlank() && uid ushr 32 != 0L && (uid and 0xffffffffL) != 0L)
        require(seen || change == InboxChange.Star || change == InboxChange.Unstar)
    }

    override fun toString() = "FlagEdit(redacted)"
}

internal class FlagReport(
    val confirmed: Set<Long>,
    val stale: Int,
    val unsupported: Int = 0,
    private val applied: Set<Pair<Long, InboxChange>> = emptySet()
) {
    fun acknowledges(uid: Long, change: InboxChange) = (uid to change) in applied
    val changed get() = confirmed.isNotEmpty() || stale > 0 || unsupported > 0
}

internal class FlagState(val copyGeneration: String? = null) {
    private data class Key(val folder: String, val uid: Long, val seen: Boolean)
    private val edits = linkedMapOf<Key, FlagEdit>()
    private val cached = linkedMapOf<Key, FlagEdit>()
    val pending get() = edits.values.toList()
    val applied get() = cached.values.toList()

    fun add(folder: String, ids: List<Long>, change: InboxChange, acknowledged: Boolean = false) {
        for (uid in ids) {
            val edit = FlagEdit(folder, uid, change)
            val key = Key(folder, uid, edit.seen)
            edits.remove(key)
            cached.remove(key)
            if (acknowledged) cached[key] = edit else edits[key] = edit
        }
        check(edits.size <= 10_000)
        while (cached.size > 10_000) cached.remove(cached.keys.first())
    }

    fun restore(edit: FlagEdit, acknowledged: Boolean, generation: String?) {
        if (acknowledged && generation != copyGeneration) return
        add(edit.folder, listOf(edit.uid), edit.change, acknowledged)
    }

    fun fetched(folder: String, rows: List<Letter>, copied: List<Letter> = emptyList()): Int {
        val ids = rows.mapTo(hashSetOf()) { it.uid }
        val validity = ids.firstOrNull()?.ushr(32)
        val before = edits.size
        if (validity != null && validity > 0 && ids.all { it ushr 32 == validity }) {
            edits.keys.removeAll { it.folder == folder && it.uid ushr 32 != validity }
            cached.keys.removeAll { it.folder == folder && it.uid ushr 32 != validity }
        }
        cached.keys.removeAll { it.folder == folder && it.uid in ids }
        if (copyGeneration != null && copied.isNotEmpty()) {
            val originals = copied.associateBy { it.uid }
            for (fresh in rows) {
                val saved = originals[fresh.uid] ?: continue
                fun remember(seen: Boolean, change: InboxChange) {
                    if (Key(folder, fresh.uid, seen) !in edits) add(folder, listOf(fresh.uid), change, true)
                }
                if (saved.read != fresh.read) remember(true, if (fresh.read) InboxChange.Read else InboxChange.Unread)
                if (saved.starred != fresh.starred) remember(false, if (fresh.starred) InboxChange.Star else InboxChange.Unstar)
            }
        }
        return before - edits.size
    }

    fun searchResults(folder: String, rows: List<Letter>) = overlay(folder, rows, includeAcknowledged = false)

    fun project(folder: String, rows: List<Letter>) = overlay(folder, rows, includeAcknowledged = true)

    private fun overlay(folder: String, rows: List<Letter>, includeAcknowledged: Boolean): List<Letter> = rows.map { row ->
        fun value(seen: Boolean): Boolean? {
            val key = Key(folder, row.uid, seen)
            return (edits[key] ?: if (includeAcknowledged) cached[key] else null)?.enabled
        }
        val read = value(true) ?: row.read
        val starred = value(false) ?: row.starred
        if (row.read == read && row.starred == starred) row else row.copy(read = read, starred = starred)
    }

    fun replay(
        folder: String, validity: Long,
        supported: (InboxChange) -> Boolean = { true },
        apply: (Long, InboxChange) -> Unit
    ): FlagReport {
        require(validity in 1..0xffffffffL)
        val before = edits.size
        edits.keys.removeAll { it.folder == folder && it.uid ushr 32 != validity }
        var stale = before - edits.size
        var unsupported = 0
        val confirmed = mutableSetOf<Long>()
        val changes = mutableSetOf<Pair<Long, InboxChange>>()
        cached.keys.removeAll { it.folder == folder && it.uid ushr 32 != validity }
        for (edit in pending.filter { it.folder == folder }) {
            val key = Key(folder, edit.uid, edit.seen)
            try {
                Mail.checkedUid(validity, edit.uid)
                if (!supported(edit.change)) {
                    edits.remove(key)
                    unsupported++
                    continue
                }
                apply(edit.uid, edit.change)
                add(folder, listOf(edit.uid), edit.change, acknowledged = true)
                confirmed.add(edit.uid)
                changes.add(edit.uid to edit.change)
            } catch (_: MessageRemovedException) {
                edits.remove(key)
                stale++
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                break
            }
        }
        return FlagReport(confirmed, stale, unsupported, changes)
    }
}

internal class OfflineFlags(private val context: Context) {
    private fun scope(a: Account) = JSONArray().put("leoposta-flags-v1")
        .put(a.email).put(a.imap).put(a.imapPort).put(a.smtp).put(a.smtpPort).toString().toByteArray()

    internal fun file(a: Account): AtomicFile {
        val hash = MessageDigest.getInstance("SHA-256").digest(scope(a))
        return AtomicFile(context.noBackupFilesDir.resolve("offline-flags-" + hash.joinToString("") { "%02x".format(it) }))
    }

    private fun lock(a: Account) = locks[a.email.hashCode() and 15]

    private fun read(
        a: Account, generation: String? = Offline(context).copies(a).flagGeneration(), statusOnly: Boolean = false
    ): FlagState {
        val state = FlagState(generation)
        val target = file(a)
        if (!storedValue(target.baseFile, statusOnly)) return state
        val bytes = target.readFully()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, checkNotNull(Vault.keyFor(context, a)), GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(scope(a))
        val data = JSONArray(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())
        for (i in 0 until data.length()) {
            val row = data.getJSONArray(i)
            val change = FlagEdit(row.getString(0), row.getString(1).toLong(), InboxChange.valueOf(row.getString(2)))
            state.restore(change, row.getBoolean(3), row.optString(4, "").ifEmpty { null })
        }
        return state
    }

    private fun write(a: Account, state: FlagState) {
        val rows = JSONArray()
        fun put(edit: FlagEdit, acknowledged: Boolean) {
            val row = JSONArray().put(edit.folder).put(edit.uid.toString()).put(edit.change.name).put(acknowledged)
            if (acknowledged && state.copyGeneration != null) row.put(state.copyGeneration)
            rows.put(row)
        }
        state.pending.forEach { put(it, false) }
        state.applied.forEach { put(it, true) }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, checkNotNull(Vault.keyFor(context, a)))
        cipher.updateAAD(scope(a))
        check(cipher.iv.size == 12)
        val bytes = cipher.iv + cipher.doFinal(rows.toString().toByteArray())
        val target = file(a)
        val stream = target.startWrite()
        try {
            stream.write(bytes)
            stream.fd.sync()
            target.finishWrite(stream)
        } catch (error: Exception) {
            target.failWrite(stream)
            throw error
        }
        check(target.readFully().contentEquals(bytes))
    }

    private fun flush(a: Account, folder: String, state: FlagState): FlagReport {
        if (state.pending.none { it.folder == folder }) return FlagReport(emptySet(), 0)
        var result = FlagReport(emptySet(), 0)
        try {
            Mail.opened(a, folder, Folder.READ_WRITE) { box ->
                val permanent = box.permanentFlags
                fun flagFor(change: InboxChange) = when (change) {
                        InboxChange.Read, InboxChange.Unread -> Flags.Flag.SEEN
                        InboxChange.Star, InboxChange.Unstar -> Flags.Flag.FLAGGED
                        else -> error("Invalid flag")
                    }
                result = state.replay(folder, box.uidValidity, supported = { permanent.contains(flagFor(it)) }) { uid, change ->
                    val flag = flagFor(change)
                    val message = box.lookup(uid)
                    val value = change == InboxChange.Read || change == InboxChange.Star
                    if (message.isSet(flag) != value) {
                        check(Vault.keyFor(context, a) != null)
                        message.setFlag(flag, value)
                    }
                }
            }
        } catch (cancelled: CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            return result
        }
        return result
    }

    fun change(a: Account, folder: String, ids: List<Long>, change: InboxChange): InboxBatch = synchronized(lock(a)) {
        val state = read(a)
        val unique = ids.distinct()
        state.add(folder, unique, change)
        write(a, state)
        val result = flush(a, folder, state)
        val pending = state.pending.filter { it.folder == folder && it.change == change }.mapTo(hashSetOf()) { it.uid }
        val queued = unique.filterTo(hashSetOf()) { it in pending }
        val confirmed = unique.filter { result.acknowledges(it, change) && it !in queued }.associateWith { it }
        if (result.changed) write(a, state)
        InboxBatch(confirmed, unique.size - confirmed.size - queued.size, 0, null, queued)
    }

    fun opened(a: Account, folder: String, uid: Long, cached: Boolean) = synchronized(lock(a)) {
        val state = read(a)
        state.add(folder, listOf(uid), InboxChange.Read, acknowledged = !cached)
        write(a, state)
    }

    fun searchResults(a: Account, folder: String, rows: List<Letter>) = synchronized(lock(a)) {
        read(a).searchResults(folder, rows)
    }

    fun sync(a: Account, folder: String, rows: Snapshot<List<Letter>>): Snapshot<List<Letter>> = synchronized(lock(a)) {
        val state = read(a, rows.copyGeneration)
        if (!rows.cached) {
            val copies = Offline(context).copies(a)
            val saved = try {
                if (rows.copyGeneration == null) null else copies.listing(folder)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                return@synchronized Snapshot(state.searchResults(folder, rows.value), false)
            }
            if (rows.copyGeneration != saved?.generation ||
                (rows.copyGeneration == null && copies.flagGeneration() != null)) {
                return@synchronized Snapshot(state.searchResults(folder, rows.value), false)
            }
            val old = state.applied
            val discarded = state.fetched(folder, rows.value, saved?.letters.orEmpty())
            val result = flush(a, folder, state)
            if (result.changed || discarded > 0 || state.applied != old) write(a, state)
        }
        Snapshot(state.project(folder, rows.value), rows.cached, rows.copyGeneration)
    }

    fun status(a: Account): String = synchronized(lock(a)) { flagStatus(read(a, null, statusOnly = true).pending) }

    fun status(a: Account, folder: String): String = synchronized(lock(a)) {
        val count = read(a).pending.count { it.folder == folder }
        if (count == 0) "" else "$count Änderungen warten auf den Abgleich."
    }

    fun replay(a: Account) = synchronized(lock(a)) {
        val state = read(a)
        for (folder in state.pending.map { it.folder }.distinct().take(16)) {
            val result = flush(a, folder, state)
            if (result.changed) write(a, state)
        }
    }

    fun remove(a: Account) = synchronized(lock(a)) {
        file(a).delete()
    }

    private companion object {
        val locks = Array(16) { Any() }
    }
}
