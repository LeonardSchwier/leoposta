package org.schwier.leoposta

import android.content.Context
import android.util.AtomicFile
import com.sun.mail.imap.IMAPFolder
import com.sun.mail.imap.IMAPStore
import org.json.JSONArray
import org.schwier.leoposta.Mail.lookup
import java.security.MessageDigest
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.mail.Flags
import javax.mail.Folder
import javax.mail.MessagingException
import javax.mail.search.HeaderTerm

internal const val SNOOZE_KEEP = 30L * 86_400_000

internal data class SnoozeRecord(
    val id: String,
    val messageId: String,
    val origin: String,
    val until: Long,
    val key: Long = 0,
    val moving: Boolean = false,
    val refusals: Int = 0,
    val woken: Long = 0
) {
    fun due(now: Long) = woken == 0L && refusals < 5 && until <= now
    fun suppresses(message: String, now: Long) = woken > 0 && now - woken <= SNOOZE_KEEP && messageId == message
    override fun toString() = "SnoozeRecord(redacted)"
}

internal fun snoozeCopies(
    waiting: List<SnoozeRecord>, keys: List<Long>, validity: Long
): Map<Long, SnoozeRecord> {
    val free = keys.onEach { Mail.checkedUid(validity, it) }.toSortedSet()
    val result = mutableMapOf<Long, SnoozeRecord>()
    val rest = waiting.filter { record ->
        if (free.remove(record.key)) {
            result[record.key] = record
            false
        } else true
    }
    val ordered = rest.sortedWith(compareBy<SnoozeRecord>({
        when {
            it.moving && it.key ushr 32 == validity && it.key !in keys -> 2
            it.refusals >= 5 -> 1
            else -> 0
        }
    }, { it.until }))
    for ((uid, record) in free.zip(ordered)) result[uid] = record
    return result
}

internal class SnoozeBook(private val context: Context, private val a: Account) {
    private val aad = JSONArray().put("leoposta-snooze-v1").put(a.email).put(a.imap)
        .put(a.imapPort).put(a.smtp).put(a.smtpPort).toString().toByteArray()
    private val hash = MessageDigest.getInstance("SHA-256").digest(aad).joinToString("") { "%02x".format(it) }
    val file = AtomicFile(context.noBackupFilesDir.resolve("snooze-$hash"))

    fun read(): List<SnoozeRecord> = synchronized(disk) {
        if (!storedValue(file.baseFile)) return@synchronized emptyList()
        val bytes = file.readFully()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, checkNotNull(Vault.keyFor(context, a)), GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(aad)
        val rows = JSONArray(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())
        List(rows.length()) { i ->
            val row = rows.getJSONArray(i)
            SnoozeRecord(row.getString(0), row.getString(1), row.getString(2), row.getLong(3),
                row.getString(4).toLong(), row.getBoolean(5), row.getInt(6), row.getLong(7))
        }
    }

    fun save(items: List<SnoozeRecord>) = synchronized(disk) {
        val rows = JSONArray()
        for (r in items) rows.put(JSONArray().put(r.id).put(r.messageId).put(r.origin).put(r.until)
            .put(r.key.toString()).put(r.moving).put(r.refusals).put(r.woken))
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, checkNotNull(Vault.keyFor(context, a)))
        cipher.updateAAD(aad)
        check(cipher.iv.size == 12)
        val data = cipher.iv + cipher.doFinal(rows.toString().toByteArray())
        val stream = file.startWrite()
        try {
            stream.write(data)
            stream.fd.sync()
            file.finishWrite(stream)
        } catch (e: Exception) {
            file.failWrite(stream)
            throw e
        }
        check(file.readFully().contentEquals(data))
    }

    fun remove() = synchronized(disk) { file.delete() }

    private companion object { val disk = Any() }
}

internal object Snooze {
    private val turns = Array(16) { Any() }
    private fun lock(a: Account) = turns[a.email.hashCode() and 15]

    fun remove(c: Context, a: Account) = synchronized(lock(a)) { SnoozeBook(c, a).remove() }

    private fun mailbox(store: IMAPStore, create: Boolean): IMAPFolder? {
        val available = store.defaultFolder.list("*").filterIsInstance<IMAPFolder>().filter {
            it.attributes.none { name -> name.equals("\\Noselect", true) }
        }
        val found = available.firstOrNull { it.attributes.any { name -> name.equals("\\Snoozed", true) } }
            ?: available.firstOrNull { it.fullName.equals("Snoozed", true) }
            ?: available.firstOrNull { it.fullName.equals("INBOX${it.separator}Snoozed", true) }
        if (found != null || !create) return found
        val root = store.personalNamespaces.firstOrNull() ?: store.defaultFolder
        val target = root.getFolder("Snoozed") as IMAPFolder
        check(target.create(Folder.HOLDS_MESSAGES) || target.exists())
        return target
    }

    private fun <T> IMAPFolder.using(mode: Int, block: (IMAPFolder) -> T): T {
        open(mode)
        return try { block(this) } finally { runCatching { close(false) } }
    }

    private fun messageId(message: javax.mail.Message): String {
        val value = checkNotNull(message.getHeader("Message-ID")?.singleOrNull()).trim()
        require(value.length in 3..998 && value.none(Char::isISOControl))
        return value
    }

    private fun holders(box: IMAPFolder, id: String, records: List<SnoozeRecord>): Map<Long, SnoozeRecord> {
        val copies = box.search(HeaderTerm("Message-ID", id)).filter {
            !it.isExpunged && it.getHeader("Message-ID")?.singleOrNull()?.trim() == id
        }.map { Mail.identity(box.uidValidity, box.getUID(it)) }
        return snoozeCopies(records.filter { it.messageId == id && it.woken == 0L }, copies, box.uidValidity)
    }

    fun save(c: Context, a: Account, source: String, key: Long, until: Long): Boolean = synchronized(lock(a)) {
        require(until > System.currentTimeMillis())
        val book = SnoozeBook(c, a)
        val records = book.read()
        Mail.connect(a).use { store ->
            val target = checkNotNull(mailbox(store, true))
            val folder = store.getFolder(source) as IMAPFolder
            val inside = target.fullName == folder.fullName
            if (!inside) check(store.hasCapability("MOVE") && store.hasCapability("UIDPLUS"))
            folder.using(if (inside) Folder.READ_ONLY else Folder.READ_WRITE) { box ->
                val message = box.lookup(key)
                val id = messageId(message)
                val assigned = if (inside) holders(box, id, records) else emptyMap()
                val old = assigned[key]
                val item = old?.copy(until = until, refusals = 0, moving = false)
                    ?: SnoozeRecord(UUID.randomUUID().toString(), id,
                        if (inside) "INBOX" else source, until, if (inside) key else 0)
                val bindings = assigned.entries.associate { it.value.id to it.key }
                val next = records.filterNot { it.id == item.id ||
                    it.woken > 0 && it.messageId == id && it.origin == item.origin }
                    .map { r -> bindings[r.id]?.let { r.copy(key = it) } ?: r } + item
                SnoozeJobs.persist(c, until, book, next)
                if (!inside) {
                    check(Vault.keyFor(c, a) != null)
                    val moved = box.moveUIDMessages(arrayOf(message), target)?.singleOrNull()
                    if (moved != null && moved.uidvalidity in 1..0xffffffffL && moved.uid in 1..0xffffffffL) {
                        val bound = item.copy(key = Mail.identity(moved.uidvalidity, moved.uid))
                        book.save(next.dropLast(1) + bound)
                    }
                }
                !inside
            }
        }
    }

    fun current(c: Context, a: Account, folder: String, letter: Letter): SnoozeRecord? = synchronized(lock(a)) {
        val records = SnoozeBook(c, a).read()
        if (records.none { it.woken == 0L && it.messageId == letter.messageId.trim() }) return@synchronized null
        Mail.connect(a).use { store ->
            val target = mailbox(store, false) ?: return@use null
            if (folder != target.fullName) return@use null
            target.using(Folder.READ_ONLY) { box ->
                val id = messageId(box.lookup(letter.uid))
                holders(box, id, records)[letter.uid]
            }
        }
    }

    fun wake(c: Context, a: Account, id: String, automatic: Boolean = false): Boolean = synchronized(lock(a)) {
        val book = SnoozeBook(c, a)
        val records = book.read()
        val record = records.singleOrNull { it.id == id && it.woken == 0L } ?: return@synchronized false
        if (automatic && !record.due(System.currentTimeMillis())) return@synchronized false
        fun replace(next: SnoozeRecord?) {
            book.save(records.mapNotNull { if (it.id == id) next else it })
        }
        Mail.connect(a).use { store ->
            val box = mailbox(store, false)
            if (box == null) {
                replace(null)
                return@use false
            }
            val original = store.getFolder(record.origin)
            val target = if (original.exists() && (original.type and Folder.HOLDS_MESSAGES) != 0) original
                else store.getFolder("INBOX")
            check(target.fullName != box.fullName && target.exists())
            check(store.hasCapability("MOVE") && store.hasCapability("UIDPLUS"))
            box.using(Folder.READ_WRITE) { folder ->
                val held = holders(folder, record.messageId, records)
                val key = held.entries.singleOrNull { it.value.id == id }?.key
                if (key == null) {
                    val moved = record.moving && record.key ushr 32 == folder.uidValidity
                    replace(if (moved) record.copy(woken = System.currentTimeMillis()) else null)
                    return@using moved
                }
                val message = folder.lookup(key)
                check(messageId(message) == record.messageId)
                check(folder.permanentFlags.contains(Flags.Flag.SEEN))
                val claim = record.copy(key = key, moving = true)
                replace(claim)
                try {
                    message.setFlag(Flags.Flag.SEEN, false)
                    check(Vault.keyFor(c, a) != null)
                    folder.moveUIDMessages(arrayOf(message), target)
                } catch (error: MessagingException) {
                    if (folder.isOpen && runCatching { folder.lookup(key) }.isSuccess) {
                        replace(claim.copy(moving = false, refusals = record.refusals + 1))
                    }
                    throw error
                }
                replace(claim.copy(woken = System.currentTimeMillis()))
                true
            }
        }
    }

    fun schedule(c: Context) = SnoozeJobs.schedule(c)

    fun tick(c: Context, running: () -> Boolean) {
        for (a in Vault.accounts(c)) {
            if (!running()) return
            runCatching {
                val due = synchronized(lock(a)) {
                    val book = SnoozeBook(c, a)
                    val all = book.read()
                    val now = System.currentTimeMillis()
                    val kept = all.filter { it.woken == 0L || now - it.woken <= SNOOZE_KEEP }
                    if (kept.size != all.size) book.save(kept)
                    kept.filter { it.due(now) }.sortedBy { it.until }.take(30)
                }
                for (entry in due) {
                    if (!running()) return
                    wake(c, a, entry.id, automatic = true)
                }
            }
        }
    }
}
