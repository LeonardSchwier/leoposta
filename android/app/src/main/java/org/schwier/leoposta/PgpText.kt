package org.schwier.leoposta

import java.io.ByteArrayOutputStream
import java.io.InputStream
import org.bouncycastle.openpgp.PGPKeyRing
import org.bouncycastle.openpgp.PGPPublicKeyRing
import org.bouncycastle.openpgp.PGPSecretKeyRing
import org.pgpainless.PGPainless
import org.pgpainless.algorithm.DocumentSignatureType
import org.pgpainless.decryption_verification.ConsumerOptions
import org.pgpainless.encryption_signing.EncryptionOptions
import org.pgpainless.encryption_signing.ProducerOptions
import org.pgpainless.encryption_signing.SigningOptions
import org.pgpainless.key.protection.SecretKeyRingProtector
import org.pgpainless.util.Passphrase

internal class PgpResult(
    val text: String, val encrypted: Boolean, val signer: String?, val addresses: List<String> = emptyList()
)

internal object PgpText {
    fun fingerprint(key: PGPKeyRing) = PGPainless.inspectKeyRing(key).fingerprint.toString()

    fun bounded(input: InputStream, limit: Int): ByteArray {
        val result = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            require(count <= limit - result.size())
            result.write(buffer, 0, count)
        }
        return result.toByteArray()
    }

    private fun protector(key: PGPSecretKeyRing, password: Passphrase) =
        if (PGPainless.inspectKeyRing(key).isFullyDecrypted) SecretKeyRingProtector.unprotectedKeys()
        else SecretKeyRingProtector.unlockEachKeyWith(password, key)

    fun protect(
        text: String, secret: PGPSecretKeyRing?, password: String, recipient: PGPPublicKeyRing?,
        address: String, checkedFingerprint: String
    ): String {
        require(text.isNotBlank() && text.toByteArray().size <= 512 * 1024)
        val phrase = Passphrase.fromPassword(password)
        try {
            val encryption = recipient?.let {
                val info = PGPainless.inspectKeyRing(it)
                require(info.isUsableForEncryption && keyMailboxes(info.validUserIds).any { email -> email.equals(address, true) })
                require(info.fingerprint.toString().equals(checkedFingerprint.trim().replace(" ", ""), true))
                EncryptionOptions.encryptCommunications().addRecipient(it)
            }
            val signing = secret?.let {
                require(PGPainless.inspectKeyRing(it).isUsableForSigning)
                SigningOptions.get().addInlineSignature(protector(it, phrase), it, DocumentSignatureType.BINARY_DOCUMENT)
            }
            val options = when {
                encryption != null && signing != null -> ProducerOptions.signAndEncrypt(encryption, signing)
                encryption != null -> ProducerOptions.encrypt(encryption)
                signing != null -> ProducerOptions.sign(signing)
                else -> error("Missing key")
            }
            val output = ByteArrayOutputStream()
            PGPainless.encryptAndOrSign().onOutputStream(output).withOptions(options.setAsciiArmor(true))
                .use { it.write(text.toByteArray()) }
            return output.toByteArray().decodeToString()
        } finally {
            phrase.clear()
        }
    }

    fun open(armor: String, secret: PGPSecretKeyRing?, password: String, cert: PGPPublicKeyRing?): PgpResult {
        val block = armor.trim()
        require(block.length <= 1_048_576)
        require(block.startsWith("-----BEGIN PGP MESSAGE-----") && block.endsWith("-----END PGP MESSAGE-----"))
        require(block.indexOf("-----END PGP MESSAGE-----") == block.lastIndexOf("-----END PGP MESSAGE-----"))
        val phrase = Passphrase.fromPassword(password)
        try {
            val options = ConsumerOptions.get()
            if (secret != null) options.addDecryptionKey(secret, protector(secret, phrase))
            if (cert != null) options.addVerificationCert(cert)
            val stream = PGPainless.decryptAndOrVerify().onInputStream(block.byteInputStream()).withOptions(options)
            val bytes = stream.use { bounded(it, 512 * 1024) }
            val metadata = stream.metadata
            require(!metadata.hasRejectedSignatures())
            val signer = if (metadata.hasSignature) {
                require(cert != null && metadata.isVerifiedSignedBy(cert))
                fingerprint(cert)
            } else null
            require(metadata.isEncrypted || signer != null)
            val addresses = if (signer == null) emptyList() else {
                keyMailboxes(PGPainless.inspectKeyRing(checkNotNull(cert)).validUserIds)
            }
            return PgpResult(bytes.decodeToString(throwOnInvalidSequence = true), metadata.isEncrypted, signer, addresses)
        } finally {
            phrase.clear()
        }
    }
}
