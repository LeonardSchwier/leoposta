package org.schwier.leoposta

import android.content.Context
import android.net.Uri
import android.util.AtomicFile
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec

internal class SmimeKeys(private val context: Context) {
    private fun scope(a: Account, own: Boolean) =
        "leoposta-smime-v1/${monitorKey(a, "")}/${a.smtp}/${a.smtpPort}/$own".toByteArray()

    private fun file(a: Account, own: Boolean): AtomicFile {
        val hash = MessageDigest.getInstance("SHA-256").digest(scope(a, own))
        return AtomicFile(context.noBackupFilesDir.resolve("smime-" + hash.joinToString("") { "%02x".format(it) }))
    }

    fun import(a: Account, uri: Uri, own: Boolean, address: String, password: CharArray) {
        require(uri.scheme == "content")
        val bytes = requireNotNull(context.contentResolver.openInputStream(uri)).use {
            PgpText.bounded(it, 1_048_576)
        }
        try {
            if (own) Smime.identity(bytes, password, a.email) else Smime.recipient(bytes, address)
            synchronized(lock) {
                val key = checkNotNull(Vault.keyFor(context, a))
                val encrypt = Cipher.getInstance("AES/GCM/NoPadding")
                encrypt.init(Cipher.ENCRYPT_MODE, key)
                encrypt.updateAAD(scope(a, own))
                check(encrypt.iv.size == 12)
                val data = encrypt.iv + encrypt.doFinal(bytes)
                val target = file(a, own)
                val stream = target.startWrite()
                try {
                    stream.write(data)
                    stream.fd.sync()
                    target.finishWrite(stream)
                } catch (e: Exception) {
                    target.failWrite(stream)
                    throw e
                }
                check(target.readFully().contentEquals(data))
            }
        } finally {
            bytes.fill(0)
        }
    }

    private fun read(a: Account, own: Boolean): ByteArray = synchronized(lock) {
        val bytes = file(a, own).readFully()
        val key = checkNotNull(Vault.keyFor(context, a))
        val decrypt = Cipher.getInstance("AES/GCM/NoPadding")
        decrypt.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        decrypt.updateAAD(scope(a, own))
        decrypt.doFinal(bytes, 12, bytes.size - 12)
    }

    fun identity(a: Account, password: CharArray): SmimeIdentity {
        val bytes = read(a, true)
        return try { Smime.identity(bytes, password, a.email) } finally { bytes.fill(0) }
    }

    fun encrypt(a: Account, recipient: String, mime: ByteArray) =
        Smime.encryptFor(mime, recipient, read(a, false))

    fun delete(a: Account) = synchronized(lock) {
        file(a, true).delete()
        file(a, false).delete()
    }

    private companion object { val lock = Any() }
}
