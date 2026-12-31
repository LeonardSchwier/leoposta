package org.schwier.leoposta

import android.content.Context
import org.schwier.leoposta.Mail.lookup
import javax.mail.Folder
import java.util.Base64
import android.util.AtomicFile
import org.json.JSONArray
import java.io.IOException
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

class Snapshot<T>(val value: T, val cached: Boolean, internal val copyGeneration: String? = null)

internal fun Snapshot<ByteArray>.parsedMessage(fetched: ParsedMail?): Snapshot<ParsedMail> =
    Snapshot(if (cached || fetched == null) Mail.parse(value.inputStream()) else fetched, cached)

internal fun refreshSnapshot(previous: List<Letter>, current: List<Letter>, limit: Int): List<Letter> {
    if (current.isEmpty() || current.size < limit) return current
    val oldest = current.last().uid
    val older = previous.filter {
        (it.uid ushr 32) == (oldest ushr 32) && (it.uid and 0xffffffffL) < (oldest and 0xffffffffL)
    }
    return (current + older).take(5000)
}

class Offline(private val context: Context) {
    private fun directory(a: Account): String {
        val scope = JSONArray().put(a.email).put(a.imap).put(a.imapPort).toString().toByteArray()
        return "offline/" + MessageDigest.getInstance("SHA-256").digest(scope).joinToString("") { "%02x".format(it) }
    }

    fun remove(a: Account) {
        for (root in listOf(context.cacheDir, context.noBackupFilesDir)) {
            val file = root.resolve(directory(a))
            if (file.exists() && !file.deleteRecursively()) throw IOException()
        }
    }

    internal fun copies(a: Account, check: () -> Unit = {}) = MailCopyStore(
        context.noBackupFilesDir, a, { Vault.keyFor(context, a) }, check,
        clearCache = { remove(a) }, accountLock = Vault
    )

    internal fun removeAccount(a: Account) = copies(a).eraseAccount()

    fun folders(a: Account) = load(a, "folders", "", 0,
        { Mail.folders(a) }, { JSONArray(it).toString() }, {
            val names = JSONArray(it)
            List(names.length()) { i -> names.getString(i) }
        }, managed = { folders()?.let { Snapshot(it, true) } })

    fun list(a: Account, folder: String, limit: Int = 100, durable: Boolean = false) = load(a, "list", folder, 0,
        { Mail.list(a, folder, limit) }, { entries ->
            val rows = JSONArray()
            for (e in entries) rows.put(JSONArray().put(e.uid.toString()).put(e.from)
                .put(e.subject).put(e.date).put(e.read).put(e.starred).put(e.replyTo)
                .put(e.to).put(e.cc).put(e.messageId).put(e.references))
            rows.toString()
        }, {
            val rows = JSONArray(it)
            List(rows.length()) { i ->
                val row = rows.getJSONArray(i)
                Letter(row.getString(0).toLong(), row.getString(1), row.getString(2),
                    row.getLong(3), row.getBoolean(4), row.getBoolean(5), row.getString(6),
                    row.optString(7), row.optString(8), row.optString(9), row.optString(10))
            }
        }, durable, { previous, current -> refreshSnapshot(previous, current, limit) }, {
            listing(folder)?.let { Snapshot(it.letters.take(limit), true, it.generation) }
        })

    fun read(a: Account, folder: String, uid: Long,
             fetch: () -> String = { Mail.read(a, folder, uid) }) =
        load(a, "body", folder, uid, fetch, { it }, { it }, managed = {
            message(folder, uid)?.let { Snapshot(Mail.parse(it.inputStream()).text, true) }
        })

    internal fun message(a: Account, folder: String, uid: Long,
                         copy: (() -> ByteArray)? = null): Snapshot<ParsedMail> {
        var parsed: ParsedMail? = null
        val raw = load(a, "mime", folder, uid, {
            copy?.invoke() ?: Mail.opened(a, folder, Folder.READ_WRITE) { box ->
                val m = box.lookup(uid)
                val bytes = Mail.raw(m.mimeStream)
                val origin = runCatching { MailOrigin.from(a, folder, box, m) }.getOrNull()
                parsed = Mail.parse(bytes.inputStream(), origin)
                m.setFlag(javax.mail.Flags.Flag.SEEN, true)
                bytes
            }
        }, { Base64.getEncoder().encodeToString(it) }, { Base64.getDecoder().decode(it) }, copy != null,
            managed = { message(folder, uid)?.let { Snapshot(it, true) } })
        return raw.parsedMessage(parsed)
    }

    private fun <T> load(a: Account, kind: String, folder: String, uid: Long,
                         fetch: () -> T, encode: (T) -> String, decode: (String) -> T, durable: Boolean = false,
                         merge: ((T, T) -> T)? = null, managed: MailCopyStore.() -> Snapshot<T>?): Snapshot<T> {
        val store = copies(a)
        val scope = JSONArray().put(kind).put(a.email).put(a.imap).put(a.imapPort)
            .put(folder).put(uid.toString()).toString().toByteArray()
        val digest = MessageDigest.getInstance("SHA-256").digest(scope)
        val name = digest.joinToString("") { "%02x".format(it) }
        val file = AtomicFile(context.cacheDir.resolve("${directory(a)}/$name"))
        val mirror = AtomicFile(context.noBackupFilesDir.resolve("${directory(a)}/$name"))
        val key = Vault.keyFor(context, a) ?: if (durable) error("Removed account") else return Snapshot(fetch(), false)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        fun cached(source: AtomicFile): T {
            val bytes = source.readFully()
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
            cipher.updateAAD(digest)
            return decode(cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString())
        }
        val generation = if (kind == "list") store.flagGeneration() else null
        val value = try {
            fetch()
        } catch (e: Exception) {
            if (!canReadMailCopy(e)) throw e
            store.managed()?.let { return it }
            val saved = try {
                store.legacy(key) { cached(if (storedValue(mirror.baseFile)) mirror else file) } ?: throw e
            } catch (_: Exception) {
                throw e
            }
            return Snapshot(saved, true)
        }
        try {
            store.legacy(key) {
                val pinned = storedValue(mirror.baseFile)
                val snapshot = if (pinned && !durable && merge != null) merge(cached(mirror), value) else value
                cipher.init(Cipher.ENCRYPT_MODE, key)
                cipher.updateAAD(digest)
                val payload = cipher.doFinal(encode(snapshot).toByteArray())
                val destination = if (durable || pinned) mirror else file
                val output = destination.startWrite()
                try {
                    output.write(cipher.iv)
                    output.write(payload)
                    destination.finishWrite(output)
                    if (destination === mirror) {
                        check(mirror.baseFile.exists())
                        file.delete()
                    }
                } catch (e: Exception) {
                    destination.failWrite(output)
                    throw e
                }
            }
        } catch (e: Exception) {
            if (durable) throw e
        }
        return Snapshot(value, false, generation)
    }
}
