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

    @Test fun signedTextNamesTheKeyAndDistinguishesTheAuthorFromAnUnrelatedSender() {
        val example = generateSequence(java.io.File(".").absoluteFile) { it.parentFile }
            .map { it.resolve("docs/contracts/mail-signatures.json") }.first { it.isFile }
            .readText().let { org.json.JSONObject(it) }
        val author = example.getString("signer")
        val signed = PgpText.protect("sample", alice, "fixture", null, "", "")
        val opened = PgpText.open(signed, null, "", PGPainless.extractCertificate(alice))
        val fingerprint = PgpText.fingerprint(alice)
        val rows = example.getJSONArray("authors")
        for (i in 0 until rows.length()) {
            val row = rows.getJSONObject(i)
            val from = if (row.isNull("mailbox")) "" else row.getString("mailbox")
            val result = opened.signatureNotice(from)
            assertTrue(result.contains(fingerprint))
            assertTrue(result.contains(author))
            assertTrue(result.contains("Fingerabdruck unabhängig prüfen"))
            assertTrue(result.contains("Absenderidentität ungeprüft"))
            assertTrue(result.contains("Betreff, Datum und Empfänger"))
            assertTrue(result.contains("nur den angezeigten Text"))
            assertEquals(row.getBoolean("matches"), result.contains("Adresse stimmt überein"))
            if (from.isEmpty()) assertTrue(result.contains("Absenderadresse nicht eindeutig"))
            else if (!row.getBoolean("matches")) assertTrue(result.contains("Absenderadresse weicht ab"))
        }
        assertFalse(PgpResult("x", true, null).signatureNotice(author).contains("stimmt überein"))
        assertTrue(PgpResult("x", true, null).signatureNotice(author).contains("Ohne geprüfte Signatur"))
        assertFalse(opened.toString().contains("sample"))
    }

    @Test fun keyAddressesUseOnlyUnambiguousMailboxesAndKeepTheMatchedAddressVisible() {
        val rows = listOf(
            "Bob <bob@example.test>", "bob@example.test", "ALICE@example.test",
            "\"other@example.test\" <real@example.test>", "No Address",
            "x@example.test, y@example.test", "a@example.test\r\nSender: other@example.test"
        )
        assertEquals(listOf("bob@example.test", "ALICE@example.test", "real@example.test"), keyMailboxes(rows))
        val result = PgpResult("text", false, "012345", keyMailboxes(rows))
        val label = result.signatureNotice("alice@example.test")
        assertTrue(label.contains("Adresse stimmt überein"))
        assertTrue(label.contains("ALICE@example.test"))
        assertFalse(label.contains("bob@example.test"))
        assertFalse(result.signatureNotice("other@example.test").contains("stimmt überein"))
        assertTrue(PgpResult("text", false, "1234").signatureNotice("x@example.test").contains("Schlüsseladresse unbekannt"))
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
