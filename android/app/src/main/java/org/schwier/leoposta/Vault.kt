package org.schwier.leoposta

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import org.json.JSONArray
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

object Vault {
    private const val STORE = "AndroidKeyStore"
    private const val MODE = "AES/GCM/NoPadding"
    private fun file(c: Context) = AtomicFile(c.noBackupFilesDir.resolve("accounts"))
    private fun keys() = KeyStore.getInstance(STORE).apply { load(null) }
    private fun alias(id: String) = "leoposta.account." + UUID.fromString(id)

    fun monitoring(c: Context) = c.getSharedPreferences("alerts", 0).getBoolean("enabled", false)
    fun setMonitoring(c: Context, enabled: Boolean) =
        c.getSharedPreferences("alerts", 0).edit().putBoolean("enabled", enabled).apply()

    @Synchronized internal fun checkStatus(c: Context, a: Account) {
        check(storedValue(file(c).baseFile, statusOnly = true) && a in accounts(c))
    }

    @Synchronized fun accounts(c: Context): List<Account> {
        val store = keys()
        val f = file(c)
        if (!storedValue(f.baseFile)) return emptyList()
        return f.openRead().use { input ->
            val rows = JSONArray(input.bufferedReader().readText())
            List(rows.length()) { i ->
                val row = rows.getJSONArray(i)
                val key = store.getKey(alias(row.getString(0)), null) as SecretKey
                val cipher = Cipher.getInstance(MODE)
                val decoder = java.util.Base64.getDecoder()
                cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, decoder.decode(row.getString(1))))
                val fields = JSONArray(String(cipher.doFinal(decoder.decode(row.getString(2))), Charsets.UTF_8))
                Account(fields.getString(0), fields.getString(1), fields.getString(2),
                    fields.getString(3), fields.getInt(4), fields.getInt(5), fields.optBoolean(6, true), fields.optBoolean(7, true))
            }
        }
    }

    @Synchronized internal fun accountKeyId(c: Context, a: Account): String? {
        val index = accounts(c).indexOf(a)
        if (index < 0) return null
        val row = JSONArray(file(c).readFully().decodeToString()).getJSONArray(index)
        return row.getString(0)
    }

    @Synchronized fun keyFor(c: Context, a: Account): SecretKey? {
        val id = accountKeyId(c, a) ?: return null
        return keys().getKey(alias(id), null) as SecretKey
    }

    @Synchronized fun replace(c: Context, accounts: List<Account>) {
        val f = file(c)
        val previous = accounts(c)
        val old = if (previous.isEmpty()) JSONArray() else JSONArray(f.readFully().decodeToString())
        val rows = JSONArray()
        val active = mutableSetOf<String>()
        val encoder = java.util.Base64.getEncoder()
        for (a in accounts) {
            val index = previous.indexOf(a)
            if (index >= 0) {
                val row = old.getJSONArray(index)
                rows.put(row)
                active.add(alias(row.getString(0)))
                continue
            }
            val id = UUID.randomUUID().toString()
            active.add(alias(id))
            val key = KeyGenerator.getInstance("AES", STORE).run {
                init(KeyGenParameterSpec.Builder(alias(id),
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                    .setKeySize(256).setBlockModes("GCM").setEncryptionPaddings("NoPadding").build())
                generateKey()
            }
            val cipher = Cipher.getInstance(MODE)
            cipher.init(Cipher.ENCRYPT_MODE, key)
            val fields = JSONArray().put(a.email).put(a.password).put(a.imap).put(a.smtp)
                .put(a.imapPort).put(a.smtpPort).put(a.imapTls).put(a.smtpTls)
            val payload = cipher.doFinal(fields.toString().toByteArray())
            rows.put(JSONArray().put(id).put(encoder.encodeToString(cipher.iv)).put(encoder.encodeToString(payload)))
        }
        val stream = f.startWrite()
        try {
            stream.write(rows.toString().toByteArray())
            f.finishWrite(stream)
        } catch (e: Exception) {
            f.failWrite(stream)
            throw e
        }
        check(accounts(c) == accounts)
        val store = keys()
        store.aliases().toList().filter { it.startsWith("leoposta.account.") && it !in active }
            .forEach { store.deleteEntry(it) }
    }
}
