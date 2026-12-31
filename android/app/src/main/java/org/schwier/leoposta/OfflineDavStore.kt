package org.schwier.leoposta

import android.content.Context
import android.util.AtomicFile
import java.io.ByteArrayOutputStream
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.IllegalBlockSizeException
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class OfflineDavDamage(hash: MessageDigest) : Exception() {
    constructor(bytes: ByteArray) : this(MessageDigest.getInstance("SHA-256").apply { update(bytes) })
    private val digest = hash.digest()

    fun sameFile(issue: OfflineDavDamage) = MessageDigest.isEqual(digest, issue.digest)
}

internal class OfflineDavStore(
    private val context: Context,
    private val account: Account,
    private val kind: DavKind,
    private val login: DavLogin,
    private val checkActive: () -> Unit
) {
    companion object {
        private const val IV = 12
        private const val OVERHEAD = IV + 16
        private const val MODE = "AES/GCM/NoPadding"

        fun checkBinding(original: DavLogin, login: DavLogin, verified: Boolean) {
            check(original.url == login.url && original.user == login.user)
            check(verified || original == login)
        }

        fun readEnvelope(input: InputStream, length: Long, checkActive: () -> Unit): ByteArray {
            if (length < 0L) throw IOException()
            val source = DataInputStream(input)
            if (length > OfflineDavCodec.LIMIT + OVERHEAD) {
                val digest = MessageDigest.getInstance("SHA-256")
                val buffer = ByteArray(32768)
                var left = length
                while (left > 0) {
                    checkActive()
                    val size = minOf(left, buffer.size.toLong()).toInt()
                    source.readFully(buffer, 0, size)
                    digest.update(buffer, 0, size)
                    left -= size
                }
                if (source.read() != -1) throw IOException()
                throw OfflineDavDamage(digest)
            }
            val out = ByteArray(length.toInt())
            source.readFully(out)
            if (source.read() != -1) throw IOException()
            return out
        }

        private fun scope(account: Account, kind: DavKind, login: DavLogin? = null): ByteArray {
            val buffer = ByteArrayOutputStream()
            DataOutputStream(buffer).use { out ->
                fun text(value: String) {
                    val bytes = value.encodeToByteArray(throwOnInvalidSequence = true)
                    out.writeInt(bytes.size)
                    out.write(bytes)
                }
                text("leoposta.dav.offline.v1")
                text(account.email)
                text(account.imap)
                out.writeInt(account.imapPort)
                out.writeBoolean(account.imapTls)
                text(kind.name)
                if (login != null) {
                    text(login.url)
                    text(login.user)
                }
            }
            return buffer.toByteArray()
        }

        fun file(context: Context, account: Account, kind: DavKind): File {
            val digest = MessageDigest.getInstance("SHA-256").digest(scope(account, kind))
            val id = Base64.getUrlEncoder().withoutPadding().encodeToString(digest)
            return context.noBackupFilesDir.resolve("offline-dav-$id")
        }

        fun exists(context: Context, account: Account, kind: DavKind) = synchronized(Dav) {
            storedValue(file(context, account, kind))
        }

        fun clear(context: Context, account: Account, kind: DavKind) = synchronized(Dav) {
            AtomicFile(file(context, account, kind)).delete()
            check(!exists(context, account, kind))
        }
    }

    private val data = AtomicFile(file(context, account, kind))
    private val codec = OfflineDavCodec(OfflineDavBook(login.url, kind))
    private val aad = scope(account, kind, login)

    private fun <T> guarded(action: (SecretKey) -> T): T = synchronized(Dav) {
        synchronized(Vault) {
            checkActive()
            check(Dav.load(context, account, kind) == login)
            val key = checkNotNull(Vault.keyFor(context, account))
            checkActive()
            action(key).also { checkActive() }
        }
    }

    private fun bytes(): ByteArray? {
        val stream = try {
            data.openRead()
        } catch (e: FileNotFoundException) {
            if (exists(context, account, kind)) throw e
            return null
        }
        return stream.use { readEnvelope(it, it.channel.size(), checkActive) }
    }

    private fun read(key: SecretKey): OfflineDavCopy? {
        val input = bytes() ?: return null
        if (input.size < OVERHEAD) throw OfflineDavDamage(input)
        val cipher = Cipher.getInstance(MODE)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, input, 0, IV))
        cipher.updateAAD(aad)
        val payload = try {
            cipher.doFinal(input, IV, input.size - IV)
        } catch (_: BadPaddingException) {
            throw OfflineDavDamage(input)
        } catch (_: IllegalBlockSizeException) {
            throw OfflineDavDamage(input)
        }
        return try {
            codec.decode(payload)
        } catch (_: IllegalArgumentException) {
            throw OfflineDavDamage(input)
        } finally {
            payload.fill(0)
        }
    }

    fun status() = synchronized(Dav) {
        synchronized(Vault) {
            checkActive()
            check(Dav.statusLogin(context, account, kind) == login)
            if (storedValue(data.baseFile, statusOnly = true)) guarded(::read) else null
        }
    }

    fun load() = guarded(::read)

    fun checkCurrent(previous: OfflineDavCopy?) = guarded { key ->
        check(read(key)?.revision == previous?.revision)
    }

    fun save(previous: OfflineDavCopy?, next: OfflineDavCopy) = guarded { key ->
        check(read(key)?.revision == previous?.revision && next.revision != previous?.revision)
        val cipher = Cipher.getInstance(MODE)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad)
        val payload = codec.encode(next)
        val encrypted = try {
            cipher.doFinal(payload)
        } finally {
            payload.fill(0)
        }
        val iv = cipher.iv
        check(iv.size == IV && encrypted.size == payload.size + OVERHEAD - IV)
        checkActive()
        val out = data.startWrite()
        try {
            out.write(iv)
            out.write(encrypted)
            out.fd.sync()
            checkActive()
            data.finishWrite(out)
        } catch (e: Exception) {
            data.failWrite(out)
            throw e
        }
        check((iv + encrypted).contentEquals(bytes()))
    }

    fun remove(previous: OfflineDavCopy) = guarded { key ->
        val current = checkNotNull(read(key))
        check(current.revision == previous.revision && current.changes.isEmpty())
        checkActive()
        clear(context, account, kind)
    }

    fun removeDamaged(issue: OfflineDavDamage) = guarded { key ->
        val current = try {
            read(key)
            error("Readable copy")
        } catch (e: OfflineDavDamage) {
            e
        }
        check(current.sameFile(issue))
        checkActive()
        clear(context, account, kind)
    }
}
