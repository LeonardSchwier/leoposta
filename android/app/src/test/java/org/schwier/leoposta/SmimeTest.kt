package org.schwier.leoposta

import java.io.ByteArrayOutputStream
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.cert.TrustAnchor
import java.util.Date
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.asn1.x509.*
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder
import org.junit.Assert.*
import org.junit.Test

class SmimeTest {
    private val email = "test@example.invalid"
    private val password = "fixture".toCharArray()
    private val generator = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }
    private val rootKey = generator.generateKeyPair()
    private val leafKey = generator.generateKeyPair()
    private val issuer = X500Name("CN=Fixture")
    private fun certificate(ca: Boolean) = JcaX509CertificateConverter().getCertificate(
        JcaX509v3CertificateBuilder(issuer, if (ca) BigInteger.ONE else BigInteger.TWO,
            Date(System.currentTimeMillis() - 60000), Date(System.currentTimeMillis() + 3600000),
            if (ca) issuer else X500Name("CN=Mail"), if (ca) rootKey.public else leafKey.public)
            .addExtension(Extension.basicConstraints, true, BasicConstraints(ca))
            .addExtension(Extension.keyUsage, true, KeyUsage(if (ca) KeyUsage.keyCertSign else
                KeyUsage.digitalSignature or KeyUsage.keyEncipherment))
            .addExtension(Extension.extendedKeyUsage, false, ExtendedKeyUsage(KeyPurposeId.id_kp_emailProtection))
            .addExtension(Extension.subjectAlternativeName, false, GeneralNames(GeneralName(GeneralName.rfc822Name, email)))
            .build(JcaContentSignerBuilder("SHA256withRSA").build(rootKey.private)))
    private val root = certificate(true)
    private val cert = certificate(false)
    private val trusted = SmimeEngine(setOf(TrustAnchor(root, null)))
    private val archive = ByteArrayOutputStream().also { out ->
        KeyStore.getInstance("PKCS12").apply {
            load(null, password)
            setKeyEntry("mail", leafKey.private, password, arrayOf(cert, root))
            store(out, password)
        }
    }.toByteArray()

    @Test fun signedAndEncryptedRoundTrip() {
        val id = trusted.identity(archive, password, email)
        val message = "Content-Type: text/plain; charset=UTF-8\r\n\r\nMoin".toByteArray()
        val signed = trusted.sign(message, id)
        assertArrayEquals(message, trusted.verify(signed, email))
        assertThrows(Exception::class.java) { trusted.verify(signed, "other@example.invalid") }
        assertThrows(Exception::class.java) { Smime.verify(signed, email) }
        val payload = trusted.encrypt(message, mapOf(email to cert))
        assertArrayEquals(message, trusted.decrypt(payload, id))
        payload[payload.lastIndex - 5] = (payload[payload.lastIndex - 5].toInt() xor 1).toByte()
        assertThrows(Exception::class.java) { trusted.decrypt(payload, id) }
    }

    @Test fun malformedOrUnpreparedMailCannotSend() {
        val armor = Smime.entity("application/pkcs7-mime; smime-type=signed-data", byteArrayOf(1, 2))
        assertTrue(Smime.protectedBody(armor))
        assertTrue(Smime.protectedBody(armor.substringAfter('\n')))
        assertTrue(Smime.protectedBody(armor.substringBeforeLast('\n')))
        assertFalse(Smime.readyFor(armor, email, email))
        assertFalse(Smime.protectedBody("Plain text"))
        assertThrows(Exception::class.java) { Smime.open(armor, email, null) }
        assertThrows(Exception::class.java) {
            Smime.entity("application/pkcs7-mime; smime-type=enveloped-data", byteArrayOf(1))
        }
    }

    @Test fun noAutomaticTrustOrAddressSubstitution() {
        assertThrows(Exception::class.java) { trusted.identity(archive, password, "other@example.invalid") }
        assertThrows(Exception::class.java) { trusted.identity(archive, "wrong".toCharArray(), email) }
        assertThrows(Exception::class.java) { trusted.encrypt(byteArrayOf(1), mapOf("other@example.invalid" to cert)) }
        assertThrows(Exception::class.java) { Smime.recipient(cert.encoded, email) }
    }
}
