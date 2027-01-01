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
    private val trusted = SmimeEngine { setOf(TrustAnchor(root, null)) }
    private val archive = ByteArrayOutputStream().also { out ->
        KeyStore.getInstance("PKCS12").apply {
            load(null, password)
            setKeyEntry("mail", leafKey.private, password, arrayOf(cert, root))
            store(out, password)
        }
    }.toByteArray()

    @Test fun onlyCertificateChecksLoadTheTrustStore() {
        var loads = 0
        val engine = SmimeEngine {
            loads++
            setOf(TrustAnchor(root, null))
        }
        assertEquals(0, loads)
        val draft = Draft(email, "Local draft", "Ordinary message.", null, null, emptyList(), false)
        assertFalse(engine.protectedBody(draft.body))
        assertFalse(engine.protectedBody("A note about S/MIME"))
        assertTrue(engine.protectedBody("-----BEGIN S/MIME signed-data-----"))
        assertTrue(engine.protectedBody("-----end s/mime-----"))
        assertEquals(0, loads)
        assertEquals(cert, engine.recipient(cert.encoded, email))
        assertEquals(1, loads)
        assertEquals(cert, engine.recipient(cert.encoded, email))
        assertEquals(1, loads)
        assertThrows(IllegalArgumentException::class.java) {
            engine.recipient(cert.encoded, "other@example.invalid")
        }
        assertEquals(1, loads)
    }

    @Test fun trustStoreFailureRejectsTheCertificateButKeepsPlainTextAvailable() {
        var attempts = 0
        val engine = SmimeEngine {
            attempts++
            error("Unavailable trust store")
        }
        assertFalse(engine.protectedBody("Plain text"))
        assertEquals(0, attempts)
        assertThrows(IllegalStateException::class.java) { engine.recipient(cert.encoded, email) }
        assertEquals(1, attempts)
        assertTrue(engine.protectedBody("-----BEGIN S/MIME signed-data-----"))
        assertEquals(1, attempts)
    }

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

    @Test fun checkedTextNamesTheIssuerAndDisclosesUncheckedRevocationAndUnsignedHeaders() {
        val example = generateSequence(java.io.File(".").absoluteFile) { it.parentFile }
            .map { it.resolve("docs/contracts/mail-signatures.json") }.first { it.isFile }
            .readText().let { org.json.JSONObject(it) }
        val id = trusted.identity(archive, password, email)
        val message = "Content-Type: text/plain; charset=UTF-8\r\n\r\nChecked".toByteArray()
        val signed = trusted.sign(message, id)
        val result = trusted.checkSignature(signed, email)
        assertArrayEquals(message, result.content)
        assertTrue(result.notice.contains("Adresse $email"))
        assertTrue(result.notice.contains("Aussteller CN=Fixture"))
        assertTrue(result.notice.contains("Widerruf ungeprüft"))
        assertFalse(result.notice.contains("vertrauenswürdig"))
        assertFalse(result.notice.contains("Gültige Signatur"))
        assertFalse(result.toString().contains("Checked"))
        assertFalse(result.toString().contains(email))
        assertEquals("S/MIME(redacted)", result.toString())
        assertFalse(example.getJSONArray("smime").getJSONObject(0).getBoolean("knownUnrevoked"))
        assertEquals(listOf("subject", "date", "recipients"), example.getJSONArray("unsigned").let {
            List(it.length()) { index -> it.getString(index) }
        })
        assertTrue(result.notice.contains("Betreff, Datum und Empfänger"))
        assertThrows(Exception::class.java) { trusted.checkSignature(signed, "") }
        assertThrows(Exception::class.java) { trusted.checkSignature(signed, "other@example.test") }
        assertThrows(Exception::class.java) { Smime.checkSignature(signed, email) }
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
        val loaded = trusted.identity(archive, password, email)
        assertEquals(email, loaded.email)
        assertEquals(cert, loaded.certificate)
        assertEquals(listOf(cert, root), loaded.chain)
        assertThrows(Exception::class.java) { trusted.encrypt(byteArrayOf(1), mapOf("other@example.invalid" to cert)) }
        assertThrows(Exception::class.java) { Smime.recipient(cert.encoded, email) }
    }
}
