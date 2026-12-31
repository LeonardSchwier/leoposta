package org.schwier.leoposta

import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.io.IOException
import java.nio.ByteBuffer
import java.nio.channels.FileChannel
import java.nio.file.LinkOption.NOFOLLOW_LINKS
import java.nio.file.StandardOpenOption.*
import java.security.MessageDigest
import java.util.Base64
import javax.crypto.BadPaddingException
import javax.crypto.Cipher
import javax.crypto.IllegalBlockSizeException
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal class MailCopyDamage(private val digest: ByteArray) : Exception() {
    fun matches(other: MailCopyDamage) = MessageDigest.isEqual(digest, other.digest)
}

internal class MailCopySpace : IOException()

internal class MailCopyRecords(
    root: File,
    account: Account,
    private val requireOpen: () -> Unit,
    private val free: (File) -> Long
) {
    companion object {
        const val OVERHEAD = 28
        private const val RESERVE = 256L * 1024 * 1024
        private const val MODE = "AES/GCM/NoPadding"
    }

    private fun hash() = MessageDigest.getInstance("SHA-256")
    private fun name(bytes: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    private fun digest(vararg parts: String): ByteArray {
        val buffer = ByteArrayOutputStream()
        DataOutputStream(buffer).use { out ->
            for (part in parts) {
                val raw = part.encodeToByteArray(throwOnInvalidSequence = true)
                out.writeInt(raw.size)
                out.write(raw)
            }
        }
        return hash().digest(buffer.toByteArray())
    }

    private val binding = name(digest("mail-copy-1", account.email, account.imap, account.imapPort.toString(), account.imapTls.toString()))
    val directory = root.resolve("mail-copy-$binding")
    val current = directory.resolve("current")
    private val indexKey = digest(binding, "index")

    private fun ensureFolder(file: File) {
        check(java.nio.file.Files.isDirectory(file.toPath(), NOFOLLOW_LINKS))
    }

    private fun read(file: File, max: Int, index: Boolean): ByteArray {
        requireOpen()
        ensureFolder(directory)
        ensureFolder(checkNotNull(file.parentFile))
        return FileChannel.open(file.toPath(), READ, NOFOLLOW_LINKS).use { channel ->
            val size = channel.size()
            if (size > max + OVERHEAD) {
                if (!index) throw IOException()
                val digest = hash()
                val block = ByteBuffer.allocate(32768)
                while (channel.position() < size) {
                    requireOpen()
                    block.clear()
                    block.limit(minOf(block.capacity().toLong(), size - channel.position()).toInt())
                    if (channel.read(block) <= 0) throw IOException()
                    block.flip()
                    digest.update(block)
                }
                if (size != channel.size()) throw IOException()
                throw MailCopyDamage(digest.digest())
            }
            val result = ByteBuffer.allocate(size.toInt())
            while (result.hasRemaining()) if (channel.read(result) <= 0) throw IOException()
            if (size != channel.size()) throw IOException()
            result.array()
        }
    }

    private fun decrypt(key: SecretKey, aad: ByteArray, bytes: ByteArray): ByteArray {
        if (bytes.size < OVERHEAD) throw BadPaddingException()
        val cipher = Cipher.getInstance(MODE)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes, 0, 12))
        cipher.updateAAD(aad)
        return cipher.doFinal(bytes, 12, bytes.size - 12)
    }

    private fun write(key: SecretKey, aad: ByteArray, file: File, payload: ByteArray, limit: Int): Long {
        requireOpen()
        require(payload.size <= limit)
        ensureFolder(directory)
        ensureFolder(checkNotNull(file.parentFile))
        if (free(directory) < RESERVE + payload.size + OVERHEAD) throw MailCopySpace()
        val cipher = Cipher.getInstance(MODE)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        cipher.updateAAD(aad)
        val nonce = cipher.iv
        check(nonce.size == 12)
        val record = nonce + cipher.doFinal(payload)
        check(record.size == payload.size + OVERHEAD)
        FileChannel.open(file.toPath(), WRITE, CREATE_NEW, NOFOLLOW_LINKS).use { channel ->
            val bytes = ByteBuffer.wrap(record)
            while (bytes.hasRemaining()) if (channel.write(bytes) <= 0) throw IOException()
            channel.force(true)
        }
        requireOpen()
        if (!record.contentEquals(read(file, limit, false))) throw IOException()
        if (free(directory) < RESERVE) throw MailCopySpace()
        return record.size.toLong()
    }

    fun index(key: SecretKey, file: File = current): MailCopyIndex? {
        if (java.nio.file.Files.notExists(file.toPath(), NOFOLLOW_LINKS)) return null
        val bytes = read(file, MailCopyCodec.INDEX_LIMIT, true)
        val plain = try {
            decrypt(key, indexKey, bytes)
        } catch (_: BadPaddingException) {
            throw MailCopyDamage(hash().digest(bytes))
        } catch (_: IllegalBlockSizeException) {
            throw MailCopyDamage(hash().digest(bytes))
        }
        return try {
            MailCopyCodec.decode(plain)
        } catch (_: IllegalArgumentException) {
            throw MailCopyDamage(hash().digest(bytes))
        } finally {
            plain.fill(0)
        }
    }

    fun prepare(key: SecretKey, file: File, index: MailCopyIndex) {
        val data = MailCopyCodec.encode(index)
        try {
            write(key, indexKey, file, data, MailCopyCodec.INDEX_LIMIT)
            val actual = checkNotNull(index(key, file))
            check(MailCopyCodec.encode(actual).contentEquals(data))
        } finally {
            data.fill(0)
        }
    }

    inner class Generation(private val key: SecretKey, private val generation: String) {
        val folder = directory.resolve(generation)
        val pending = directory.resolve("$generation.next")

        private fun id(path: String, uid: Long?) = if (uid == null)
            digest(binding, generation, "list", path)
        else digest(binding, generation, "mime", path, uid.toString())
        private fun limit(uid: Long?) = if (uid == null) MailCopyCodec.ROWS_LIMIT else 2097152

        fun put(path: String, uid: Long?, data: ByteArray): Long {
            val aad = id(path, uid)
            return write(key, aad, folder.resolve(name(aad)), data, limit(uid))
        }

        fun get(path: String, uid: Long?): ByteArray {
            val aad = id(path, uid)
            val bytes = read(folder.resolve(name(aad)), limit(uid), false)
            return decrypt(key, aad, bytes)
        }
    }
}
