package org.schwier.leoposta

import java.io.File
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ContactCardTest {
    private val contract = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/contact-fields.json") }
        .first { it.isFile }.readText().let(::JSONObject)

    private fun JSONArray.strings() = List(length()) { getString(it) }
    private fun parse(raw: String) = DavDocument(raw, DavKind.Contact)
    private fun card(body: String) = parse("BEGIN:VCARD\nVERSION:4.0\nUID:abc\nFN:Test\n$body\nEND:VCARD\n")

    @Test fun rowsAreOrderedByVisibleSlotEvenWhenTheFormMapIsReversed() {
        val changes = linkedMapOf("TEL#2" to "333", "EMAIL#1" to "two@example.test",
            "TEL#1" to "222", "EMAIL" to "one@example.test", "FN" to "Test", "TEL" to "111")
        val result = parse(renderContact(null, changes, ContactPhotoEdit.Keep))
        assertEquals(listOf("one@example.test", "two@example.test"), result.values("EMAIL"))
        assertEquals(listOf("111", "222", "333"), result.values("TEL"))
    }

    @Test fun groupedRowsKeepTheirSlotsAndUriPrefixes() {
        val base = card("a.EMAIL;TYPE=home:MAILTO:a@example.test\na.X-ABLabel:A\n" +
            "b.EMAIL;TYPE=work:a@example.test\nb.X-ABLabel:B\nx.TEL;VALUE=uri:tel:111\nx.X-ABLabel:X")
        assertEquals(listOf("a@example.test", "a@example.test"), base.values("EMAIL"))
        assertEquals("111", base.field("TEL"))
        val edited = parse(base.render(mapOf("EMAIL" to "z@example.test", "TEL" to "222")))
        assertTrue("a.EMAIL;TYPE=home:MAILTO:z@example.test" in edited.lines)
        assertTrue("x.TEL;VALUE=uri:tel:222" in edited.lines)
        val removed = parse(base.render(mapOf("EMAIL" to "", "TEL" to "")))
        assertTrue("b.EMAIL;TYPE=work:a@example.test" in removed.lines)
        assertTrue("b.X-ABLabel:B" in removed.lines)
        assertFalse(removed.lines.any { it.startsWith("a.") || it.startsWith("x.") })
    }

    @Test fun unsupportedBirthdaySurvivesButNewInvalidDatesFail() {
        val base = card("BDAY;VALUE=text:Spring")
        assertTrue("BDAY;VALUE=text:Spring" in base.render(mapOf("BDAY" to base.field("BDAY"))))
        for (invalid in listOf("2025-02-29", "2000-02-03 04:05:06", "2000-0203")) {
            assertThrows(IllegalArgumentException::class.java) { base.render(mapOf("BDAY" to invalid)) }
        }
        assertTrue("BDAY:20000229" in base.render(mapOf("BDAY" to "2000-02-29")))
    }

    @Test fun hiddenRowsAndSharedLabelsSurvive() {
        val rows = (1..35).joinToString("\n") { "TEL:$it" }
        val base = card("i.EMAIL:a@example.test\ni.TEL:111\ni.X-ABLabel:Shared\n$rows")
        val edited = parse(base.render(mapOf("EMAIL" to "", "TEL#32" to "")))
        assertTrue("i.X-ABLabel:Shared" in edited.lines)
        assertEquals(listOf("33", "34", "35"), edited.values("TEL").takeLast(3))
        assertThrows(IllegalArgumentException::class.java) { base.render(mapOf("TEL#33" to "")) }
    }

    private val uri = contract.getString("photo")
    private val png = Base64.getDecoder().decode(uri.substringAfter(','))
    private val jpeg = byteArrayOf(-1, -40, -1, -39)

    @Test fun sharedExamples() {
        val cases = contract.getJSONArray("cases")
        assertEquals(2, cases.length())
        for (i in 0 until cases.length()) {
            val example = cases.getJSONObject(i)
            val base = parse(example.getString("base"))
            val changes = mapOf("EMAIL#1" to contract.getString("second"), "TEL#1" to contract.getString("otherPhone"),
                "BDAY" to contract.getString("birthday"))
            val wire = renderContact(base, changes, ContactPhotoEdit.Replace(ContactPhoto.from("image/png", png)))
            assertTrue(wire.split("\r\n").all { it.toByteArray().size <= 75 })
            val result = parse(wire)
            assertEquals(example.getString("uid"), result.field("UID"))
            assertEquals(example.getString("version"), result.field("VERSION"))
            assertEquals(contract.getString("name"), result.field("FN"))
            assertTrue(result.lines.containsAll(example.getJSONArray("kept").strings() + example.getJSONArray("added").strings()))
            assertEquals(listOf(contract.getString("first"), contract.getString("second")), result.values("EMAIL"))
            assertEquals(listOf(contract.getString("phone"), contract.getString("otherPhone")), result.values("TEL"))
            assertEquals(contract.getString("birthday"), result.field("BDAY"))
            assertTrue(result.contactPhoto()?.dataUri() == uri)
            val edit = parse(renderContact(result, mapOf("NOTE" to "Müller".repeat(20)), ContactPhotoEdit.Keep))
            assertTrue(edit.contactPhoto()?.dataUri() == uri)
            val removed = parse(renderContact(edit, mapOf("EMAIL" to ""), ContactPhotoEdit.Remove))
            assertTrue(removed.values("PHOTO").isEmpty())
            assertEquals(listOf(contract.getString("second")), removed.values("EMAIL"))
        }
    }

    @Test fun photoOwnershipAndNestedData() {
        val lines = listOf("PHOTO:https://example.test/a", "a.PHOTO:$uri", "a.X-ABLabel:A",
            "PHOTO;ENCODING=BASE64;TYPE=JPG:/9j/2Q==", "X-APP:keep")
        val nested = "BEGIN:X-OTHER\nPHOTO:keep\nEND:X-OTHER"
        val base = card(lines.joinToString("\n") + "\n$nested")
        assertTrue(parse(renderContact(base, mapOf("FN" to "New"), ContactPhotoEdit.Keep)).lines.containsAll(lines))
        for (edit in listOf(ContactPhotoEdit.Remove, ContactPhotoEdit.Replace(ContactPhoto.from("image/jpeg", jpeg)))) {
            val result = parse(renderContact(base, emptyMap(), edit))
            assertTrue(nested.replace("\n", "\r\n") in result.raw)
            assertTrue("X-APP:keep" in result.lines)
            assertFalse("a.X-ABLabel:A" in result.lines)
            if (edit == ContactPhotoEdit.Remove) assertTrue(result.values("PHOTO").isEmpty())
            else assertTrue(result.values("PHOTO").single() == "data:image/jpeg;base64,/9j/2Q==")
        }
    }

    @Test fun previewRequiresBoundedCanonicalMatchingData() {
        val encoded = uri.substringAfter(',')
        for (bad in listOf("https://example.test/a", uri.replace("png", "gif"), uri.replace("png", "jpeg"),
            "data:image/png;base64,!!!!", "data:image/jpeg;base64,/9j/2R==", uri + "a".repeat(40000))) {
            val base = card("PHOTO:$bad")
            assertNull(base.contactPhoto())
            assertTrue("PHOTO:$bad" in parse(base.render(mapOf("FN" to "New"))).lines)
        }
        assertNull(card("PHOTO;ENCODING=b;TYPE=JPEG:$encoded").contactPhoto())
        assertNull(card("PHOTO;ENCODING=b;TYPE=GIF:R0lGODlh").contactPhoto())
        assertTrue(card("PHOTO:" + uri.replace(";", "\\;").replace(",", "\\,")).contactPhoto()?.dataUri() == uri)
        assertTrue(card("PHOTO;ENCODING=BASE64;TYPE=JPG:/9j/2Q==").contactPhoto()?.bytes()?.contentEquals(jpeg) == true)
    }

    @Test fun photoIsImmutableRedactedAndSizeLimited() {
        val source = png.copyOf()
        val photo = ContactPhoto.from("image/png", source)
        source.fill(0)
        photo.bytes().fill(0)
        assertTrue(photo.dataUri() == uri)
        assertFalse(photo.toString().contains(uri.substringAfter(',')))
        assertThrows(IllegalArgumentException::class.java) { ContactPhoto.from("image/jpeg", png) }
        assertThrows(IllegalArgumentException::class.java) { ContactPhoto.from("image/png", png.copyOf(29986)) }
        val replace = ContactPhotoEdit.Replace(photo)
        val large = card("X-APP:" + "ü".repeat(33000))
        assertThrows(IllegalArgumentException::class.java) { renderContact(large, emptyMap(), replace) }
        assertTrue(parse(renderContact(null, mapOf("FN" to "Test"), replace)).contactPhoto()?.dataUri() == uri)
    }

    @Test fun removingEmailKeepsSpecialDateAndRemovesOnlyOrphanMetadata() {
        val base = card("item1.EMAIL:a@example.test\nitem1.X-ABDATE:2001-02-03\nitem1.X-ABLabel:Anniversary\n" +
            "item2.EMAIL:b@example.test\nITEM2.x-ablabel:Old\nitem2.X-ABCustom:Keep")
        val edited = parse(base.render(mapOf("EMAIL" to "", "EMAIL#1" to "")))
        assertTrue("item1.X-ABDATE:2001-02-03" in edited.lines)
        assertTrue("item1.X-ABLabel:Anniversary" in edited.lines)
        assertTrue("item2.X-ABCustom:Keep" in edited.lines)
        assertFalse("ITEM2.x-ablabel:Old" in edited.lines)
    }

    @Test fun editedPhoneUriKeepsExtensionDelimitersOnTheWire() {
        val phone = "TEL;VALUE=uri:tel:+49123;ext=42"
        val base = card(phone + "\nTEL;VALUE=text:123\\;ext=5")
        val edited = parse(base.render(mapOf("TEL" to "+49456;ext=42", "TEL#1" to "456;ext=5")))
        assertTrue("TEL;VALUE=uri:tel:+49456;ext=42" in edited.lines)
        assertTrue("TEL;VALUE=text:456\\;ext=5" in edited.lines)
    }

    @Test fun photoParameterWithUrlKeepsPreviewAndRawValue() {
        val line = "PHOTO;ALTREP=\"https://example.test/a\":$uri"
        val base = card(line)
        assertEquals(uri, base.contactPhoto()?.dataUri())
        val edited = parse(base.render(mapOf("NOTE" to "Update")))
        assertTrue(line in edited.lines)
        assertEquals(uri, edited.contactPhoto()?.dataUri())
    }

    @Test fun quotedParametersAndGroupOwnership() {
        val base = card("item1.TEL;X-URL=\"urn:example\";TYPE=work:TEL:123\n" +
            "item1.X-ABLabel:Work\nitem1.X-CUSTOM:untouched\n" +
            "item2.BDAY;VALUE=date;X-CUSTOM=keep:20010203")
        assertEquals("123", base.field("TEL"))
        val edited = parse(base.render(mapOf("TEL" to "456", "BDAY" to "2020-02-29")))
        assertTrue("item1.TEL;X-URL=\"urn:example\";TYPE=work:TEL:456" in edited.lines)
        assertTrue("item2.BDAY;VALUE=date;X-CUSTOM=keep:20200229" in edited.lines)
        val removed = parse(edited.render(mapOf("TEL" to "")))
        assertTrue("item1.X-CUSTOM:untouched" in removed.lines)
        assertFalse("item1.X-ABLabel:Work" in removed.lines)
    }
}
