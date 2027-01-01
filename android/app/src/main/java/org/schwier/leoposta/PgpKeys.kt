package org.schwier.leoposta

import android.content.Context
import android.net.Uri
import android.util.AtomicFile
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import org.bouncycastle.openpgp.PGPKeyRing
import org.bouncycastle.openpgp.PGPPublicKeyRing
import org.bouncycastle.openpgp.PGPSecretKeyRing
import org.json.JSONArray
import org.pgpainless.PGPainless

internal class PgpKeys(private val context: Context) {
    private fun scope(a: Account, privateKey: Boolean) = JSONArray().put("leoposta-openpgp-v1")
        .put(a.email).put(a.imap).put(a.imapPort).put(a.smtp).put(a.smtpPort).put(privateKey)
        .toString().toByteArray()

    fun file(a: Account, privateKey: Boolean): AtomicFile {
        val hash = MessageDigest.getInstance("SHA-256").digest(scope(a, privateKey))
        return AtomicFile(context.noBackupFilesDir.resolve("pgp-" + hash.joinToString("") { "%02x".format(it) }))
    }

    fun importFile(a: Account, uri: Uri, privateKey: Boolean): String {
        require(uri.scheme == "content")
        val bytes = requireNotNull(context.contentResolver.openInputStream(uri)).use {
            PgpText.bounded(it, 512 * 1024)
        }
        try {
            val reader = PGPainless.readKeyRing()
            val key = if (privateKey) reader.secretKeyRing(bytes) else reader.publicKeyRing(bytes)
            val fingerprint = PgpText.fingerprint(requireNotNull(key))
            save(a, key)
            return fingerprint
        } finally {
            bytes.fill(0)
        }
    }

    fun save(a: Account, ring: PGPKeyRing) = synchronized(lock) {
        val privateKey = ring is PGPSecretKeyRing
        if (privateKey) require(keyMailboxes(PGPainless.inspectKeyRing(ring).validUserIds).any { it.equals(a.email, true) })
        val key = checkNotNull(Vault.keyFor(context, a))
        val encrypt = Cipher.getInstance("AES/GCM/NoPadding")
        encrypt.init(Cipher.ENCRYPT_MODE, key)
        encrypt.updateAAD(scope(a, privateKey))
        check(encrypt.iv.size == 12)
        val plain = ring.encoded
        val encrypted = try { encrypt.iv + encrypt.doFinal(plain) } finally { plain.fill(0) }
        val target = file(a, privateKey)
        val stream = target.startWrite()
        try {
            stream.write(encrypted)
            stream.fd.sync()
            target.finishWrite(stream)
        } catch (e: Exception) {
            target.failWrite(stream)
            throw e
        }
        check(target.readFully().contentEquals(encrypted))
    }

    private fun read(a: Account, privateKey: Boolean): PGPKeyRing? = synchronized(lock) {
        val target = file(a, privateKey)
        if (!storedValue(target.baseFile)) return@synchronized null
        val bytes = target.readFully()
        val key = checkNotNull(Vault.keyFor(context, a))
        val decrypt = Cipher.getInstance("AES/GCM/NoPadding")
        decrypt.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        decrypt.updateAAD(scope(a, privateKey))
        val plain = decrypt.doFinal(bytes, 12, bytes.size - 12)
        try {
            val reader = PGPainless.readKeyRing()
            if (privateKey) reader.secretKeyRing(plain) else reader.publicKeyRing(plain)
        } finally {
            plain.fill(0)
        }
    }

    fun secret(a: Account) = read(a, true) as PGPSecretKeyRing?
    fun certificate(a: Account) = read(a, false) as PGPPublicKeyRing?

    fun delete(a: Account) = synchronized(lock) {
        file(a, true).delete()
        file(a, false).delete()
    }

    private companion object {
        val lock = Any()
    }
}
