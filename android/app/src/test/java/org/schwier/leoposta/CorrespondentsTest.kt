package org.schwier.leoposta

import java.util.Properties
import javax.mail.Session
import javax.mail.internet.MimeMessage
import org.junit.Assert.*
import org.junit.Test

class CorrespondentsTest {
    private fun wire(vararg fields: String) =
        (fields.joinToString("\r\n") + "\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nText").toByteArray()

    private fun people(vararg fields: String) = correspondents(
        MimeMessage(Session.getInstance(Properties()), wire(*fields).inputStream())
    )

    @Test fun orderedDistinctPeopleFromVisibleHeadersOnly() {
        val choices = people(
            "Cc: First <A@example.test>, Last <last@example.test>",
            "From: \"Muster, Erika\" <a@example.test>",
            "To: Team: =?UTF-8?Q?J=C3=B6rg?= <b@example.test>, c@example.test;",
            "To: Other <B@example.test>,\r\n d@example.test",
            "Reply-To: reply@example.test",
            "Bcc: hidden@example.test"
        )
        assertEquals(listOf("a", "b", "c", "d", "last").map { "$it@example.test" }, choices.map { it.email })
        assertEquals(listOf("Muster, Erika", "Jörg", "c@example.test", "d@example.test", "Last"), choices.map { it.name })
        assertTrue(choices.all { it.toString() == "DavAddress(redacted)" })
    }

    @Test fun tabsAndValidUnsupportedMailboxesDoNotHideOtherChoices() {
        val addresses = listOf("first@example.test", "second@example.test")
        for (field in listOf(
            "first@example.test,\tsecond@example.test",
            "first@example.test, O'Neil <o'neil@example.test>, second@example.test"
        )) assertEquals(addresses, people("Cc: $field").map { it.email })
    }

    @Test fun badFieldsAreAtomicAndIndependent() {
        for (bad in listOf("before@example.test, <missing", "before@example.test, not-an-email",
            "x\u0000y@example.test", "\"bad\u0001name\" <fake@example.test>",
            "Group: before@example.test, invalid;", "x".repeat(8193) + " <big@example.test>")) {
            assertEquals(listOf("own@example.test"), people("To: $bad", "Cc: own@example.test").map { it.email })
        }
        assertTrue(people("Reply-To: reply@example.test", "Bcc: hidden@example.test").isEmpty())
    }

    @Test fun boundedChoicesAndNames() {
        val addresses = (0..110).joinToString(", ") { "p$it@example.test" }
        val choices = people("From: ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ <p0@example.test>", "To: $addresses")
        assertEquals(100, choices.size)
        assertEquals("Z".repeat(128), choices.first().name)
        assertEquals("p99@example.test", choices.last().email)
    }

    @Test fun exactMatchInAnyCardAndSlot() {
        fun row(uid: String, fields: String) = DavResource("$uid.vcf", "\"etag\"",
            DavDocument("BEGIN:VCARD\nVERSION:4.0\nUID:$uid\nFN:Test\n$fields\nEND:VCARD\n", DavKind.Contact))
        val rows = listOf(row("one", "EMAIL:prefixone@example.test"),
            row("two", "EMAIL:first@example.test\nitem1.EMAIL;TYPE=work:MAILTO:Two@example.test"))
        assertFalse(hasContactAddress(rows, "one@example.test"))
        assertTrue(hasContactAddress(rows, "TWO@example.test"))
    }

    @Test fun readerOffersOnlyPeopleFromCurrentMessage() {
        val mail = Mail.parse(wire("From: First <first@example.test>", "To: next@example.test",
            "Cc: Team: last@example.test;", "Bcc: private@example.test").inputStream())
        assertEquals(listOf("first", "next", "last").map { "$it@example.test" }, mail.people.map { it.email })
        assertEquals("first@example.test", mail.from)
        assertEquals("Text", mail.text)
        val other = Mail.parse(wire("Return-Path: <bounce@example.test>", "Reply-To: reply@example.test",
            "To: own@example.test").inputStream())
        assertEquals("own@example.test", other.people.single().email)
        assertFalse(other.toString().contains("own@example.test"))
    }
}
