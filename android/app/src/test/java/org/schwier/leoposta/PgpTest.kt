package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test
import org.pgpainless.PGPainless

class PgpTest {
    private val alice = PGPainless.generateKeyRing().modernKeyRing("Alice <alice@example.test>", "fixture")
    private val bob = PGPainless.generateKeyRing().modernKeyRing("Bob <bob@example.test>", "fixture")
    private val certificate = PGPainless.extractCertificate(bob)

    @Test fun signedEncryptionBindsRecipientAndVerifiesAfterClose() {
        val text = "Grüße\nSecond line"
        val output = PgpText.protect(text, alice, "fixture", certificate, "bob@example.test", PgpText.fingerprint(certificate))
        assertFalse(output.contains("Second line"))
        val result = PgpText.open(output, bob, "fixture", PGPainless.extractCertificate(alice))
        assertEquals(text, result.text)
        assertTrue(result.encrypted)
        assertEquals(PgpText.fingerprint(alice), result.signer)
    }

    @Test fun requiresCheckedFingerprintAndMatchingMailbox() {
        assertThrows(IllegalArgumentException::class.java) {
            PgpText.protect("sample", null, "", certificate, "bob@example.test", "")
        }
        assertThrows(IllegalArgumentException::class.java) {
            PgpText.protect("sample", null, "", certificate, "other@example.test", PgpText.fingerprint(certificate))
        }
    }

    @Test fun signedOnlyWithUnknownCertificateFailsClosed() {
        val signed = PgpText.protect("sample", alice, "fixture", null, "", "")
        val read = PgpText.open(signed, null, "", PGPainless.extractCertificate(alice))
        assertFalse(read.encrypted)
        assertEquals(PgpText.fingerprint(alice), read.signer)
        assertThrows(Exception::class.java) { PgpText.open(signed, null, "", certificate) }
        assertThrows(Exception::class.java) { PgpText.open("plain", null, "", certificate) }
    }
}
