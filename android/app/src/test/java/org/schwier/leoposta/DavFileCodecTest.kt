package org.schwier.leoposta

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.schwier.leoposta.DavKind.Contact
import org.schwier.leoposta.DavKind.Event

class DavFileCodecTest {
    private fun card(body: String = "FN:Test") = "BEGIN:VCARD\nVERSION:4.0\n$body\nEND:VCARD\n"
    private fun calendar(body: String) = "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//Test//EN\n$body\nEND:VCALENDAR\n"
    private fun event(body: String) = "BEGIN:VEVENT\nDTSTART:20261101T080000Z\n$body\nEND:VEVENT"
    private fun parse(kind: DavKind, text: String) = DavFileCodec.parse(kind, text.toByteArray())
    private fun refused(block: () -> Unit) {
        val error = assertThrows(IllegalArgumentException::class.java) { block() }
        assertFalse(error.message.orEmpty().contains("vertraulich"))
    }

    @Test fun sharedExamplesAndRoundTrips() {
        val contract = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
            .map { it.resolve("docs/contracts/dav-files.json") }.first { it.isFile }.readText().let(::JSONObject)
        val cases = contract.getJSONArray("cases")
        for (index in 0 until cases.length()) {
            val fixture = cases.getJSONObject(index)
            val label = fixture.getString("id")
            val kind = DavKind.valueOf(fixture.getString("kind"))
            val source = fixture.getString("source")
            val batch = parse(kind, source)
            val expected = fixture.getJSONArray("expected")
            assertEquals(label, fixture.getInt("rejected"), batch.rejected)
            assertEquals(label, expected.length(), batch.records.size)
            val ids = batch.records.map { it.uid }
            assertTrue(ids.all { it.isNotBlank() })
            assertEquals(ids, parse(kind, source).records.map { it.uid })
            val documents = batch.records.map { it.text }
            documents.forEachIndexed { i, document ->
                val row = expected.getJSONObject(i)
                val lines = unfoldDav(document)
                for (field in listOf("contains", "excludes")) {
                    val checks = row.optJSONArray(field) ?: continue
                    for (n in 0 until checks.length()) {
                        assertEquals(label, field == "contains", checks.getString(n) in lines)
                    }
                }
            }
            assertEquals(ids.toSet(), DavFileCodec.existingIds(kind, documents))
            val bytes = DavFileCodec.export(kind, documents)
            assertTrue(bytes.decodeToString().endsWith("\r\n"))
            assertFalse(bytes.decodeToString().replace("\r\n", "").contains('\n'))
            val result = DavFileCodec.parse(kind, bytes)
            assertEquals(documents, result.records.map { it.text })
        }
    }

    @Test fun normalizedKeysKeepOriginalPropertiesAndHidePrivateData() {
        val source = card("item1.UID;VALUE=uri:URN:UUID:vertraulich\nitem2.FN:Grün\nX-TEST:a:b")
        val batch = parse(Contact, source + card("UID:vertraulich"))
        val row = batch.records.single()
        assertEquals("vertraulich", row.uid)
        assertEquals(1, batch.duplicates)
        assertEquals(0, batch.rejected)
        assertEquals(listOf("item2.FN:Grün"), unfoldDav(row.text).filter { key(it) == "FN" })
        assertTrue(row.text.contains("URN:UUID:vertraulich"))
        assertTrue(row.text.contains("X-TEST:a:b"))
        assertFalse("$row $batch ${batch.reasons}".contains("vertraulich"))
    }

    @Test fun rejectsBadCardsIndividuallyAndLimitsDiagnostics() {
        val batch = parse(Contact, card("UID:1") + card("UID:vertraulich").replace("4.0", "2.1") +
            card("UID:vertraulich\nUID:2") + card("NOTE:" + "ü".repeat(32768)) +
            card("UID:3").replace("VERSION:4.0\n", ""))
        assertEquals("1", batch.records.single().uid)
        assertEquals(4, batch.rejected)
        assertTrue(batch.reasons.size in 1..3)
        assertFalse(batch.reasons.joinToString().contains("vertraulich"))
    }

    @Test fun rejectsAmbiguousAndInvalidInputs() {
        refused { DavFileCodec.parse(Contact, card().toByteArray() + byteArrayOf(0xc3.toByte())) }
        refused { parse(Contact, card() + "vertraulich") }
        refused { parse(Contact, card(card())) }
        refused { parse(Contact, card("FN:a\u0000b")) }
        refused { parse(Event, calendar(event("UID:one")) + calendar(event("UID:two"))) }
        refused { parse(Event, calendar(event("UID:one\nBEGIN:VALARM"))) }
        refused { parse(Event, calendar(event("UID:one\nEND:VTODO"))) }
        refused { parse(Event, calendar(event("UID:one\nUID:two"))) }
        refused { parse(DavKind.Task, calendar(event("UID:one"))) }
    }

    @Test fun rejectOversizedFilesAndExpandedBatches() {
        assertEquals(2 * 1024 * 1024, DavFileCodec.MAX_BYTES)
        refused { DavFileCodec.parse(Contact, ByteArray(DavFileCodec.MAX_BYTES + 1)) }
        val cards = (1..500).joinToString("") { card("UID:$it\nFN:Test") }
        assertEquals(500, parse(Contact, cards).records.size)
        refused { parse(Contact, cards + card("UID:501")) }
        val zone = "BEGIN:VTIMEZONE\nTZID:Test\nX-NOTE:" + "x".repeat(30000) + "\nEND:VTIMEZONE"
        val events = (1..500).joinToString("\n") { event("UID:$it").replace("DTSTART:", "DTSTART;TZID=\"Test\":").replace("Z\n", "\n") }
        refused { parse(Event, calendar("$zone\n$events")) }
    }

    @Test fun unsafeSchedulingAndAlarmsSkipTheEntireSeries() {
        val safe = event("UID:one\nATTACH:https://files.example.test/link")
        val invited = event("UID:two\nRECURRENCE-ID:20261101T080000Z\nATTEN\n DEE:mailto:test@example.test")
        val alarm = event("UID:three\nBEGIN:VALARM\nACTION:EMAIL\nEND:VALARM")
        val owner = event("UID:four\nORGANIZER:mailto:test@example.test")
        val source = calendar(listOf(safe, event("UID:two"), invited, alarm, owner).joinToString("\n"))
        val batch = parse(Event, source)
        assertEquals("one", batch.records.single().uid)
        assertEquals(3, batch.rejected)
        assertTrue(batch.records.single().text.contains("ATTACH:https://files.example.test/link"))
        refused { parse(Event, calendar(safe).replace("VERSION:", "METHOD:REQUEST\nVERSION:")) }
    }

    @Test fun repeatedEventsAndExceptionsAreCountedOncePerDuplicate() {
        val master = event("UID:s\nRRULE:FREQ=DAILY;COUNT=3")
        val exception = event("UID:s\nRECURRENCE-ID:20261102T080000Z")
        val batch = parse(Event, calendar("$master\n$exception\n$master\n$exception"))
        assertEquals(2, batch.duplicates)
        assertEquals(2, davRanges(unfoldDav(batch.records.single().text), "VEVENT").size)
    }

    @Test fun conflictingOccurrenceIdentitiesAreNeverCollapsed() {
        val master = event("UID:s\nRRULE:FREQ=DAILY;COUNT=3")
        val first = event("UID:s\nRECURRENCE-ID;TZID=Local:20261102T080000\nSUMMARY:First")
        val other = first.replace("TZID=Local", "TZID=Elsewhere")
        refused { parse(Event, calendar("$master\n$first\n$other")) }
        refused { parse(Event, calendar("$master\n$first\n" + first.replace("First", "Second"))) }
        refused { parse(Event, calendar("$master\n" + master.replace("COUNT=3", "COUNT=5"))) }
    }

    @Test fun exportPreservesTasksJournalsAlarmsAndZoneDefinitions() {
        val zone = "BEGIN:VTIMEZONE\nTZID:Local\nX-RULE:first\nEND:VTIMEZONE"
        val entry = event("UID:e\nATTENDEE:mailto:test@example.test\nBEGIN:VALARM\nACTION:AUDIO\nEND:VALARM")
        val task = "BEGIN:VTODO\nUID:t\nSUMMARY:Aufgabe\nEND:VTODO"
        val journal = "BEGIN:VJOURNAL\nUID:j\nSUMMARY:Notiz\nEND:VJOURNAL"
        val docs = listOf(calendar("$zone\n$entry"), calendar("$zone\n$task"), calendar(journal))
        assertEquals(setOf("t", "e", "j"), DavFileCodec.existingIds(Event, docs))
        val lines = unfoldDav(DavFileCodec.export(Event, docs).decodeToString())
        assertEquals(1, lines.count { it == "BEGIN:VCALENDAR" })
        assertEquals(1, lines.count { it == "BEGIN:VTIMEZONE" })
        for (block in listOf(entry, task, journal, zone)) assertTrue(lines.containsAll(block.lines()))
        refused { DavFileCodec.export(Event, docs + calendar(zone.replace("first", "second") + "\n" + event("UID:f"))) }
    }

    @Test fun foldsSupplementaryCharactersByUtf8OctetsOnEveryPhysicalLine() {
        for (prefixBytes in listOf(72, 73)) {
            val prefix = "NOTE:" + "a".repeat(prefixBytes - 5)
            val note = prefix + "🌿" + "b".repeat(prefixBytes - 5) + "🌿" + "ü".repeat(90)
            val text = parse(Contact, card("UID:fold\nFN:Test\n$note")).records.single().text
            val lines = text.split("\r\n")
            assertTrue(lines.count { it.startsWith(" ") } >= 3)
            for (line in lines) assertTrue(line.toByteArray().size <= 75)
            assertEquals(note, unfoldDav(text).single { it.startsWith("NOTE:") })
        }
    }

    @Test fun existingSnapshotsCanExceedTheCreationLimit() {
        val docs = (1..2000).map { card("UID:$it\nFN:Test") }
        assertEquals(2000, DavFileCodec.existingIds(Contact, docs).size)
        val lines = unfoldDav(DavFileCodec.export(Contact, docs).decodeToString())
        assertEquals(2000, lines.count { it == "BEGIN:VCARD" })
        refused { DavFileCodec.export(Contact, docs + card("UID:2001")) }
    }

    @Test fun refuseEmptyOrIncompleteSnapshots() {
        refused { DavFileCodec.export(Contact, emptyList()) }
        refused { DavFileCodec.export(Event, listOf(calendar(""))) }
        refused { DavFileCodec.export(Contact, listOf(card("UID:a"), "vertraulich")) }
        refused { DavFileCodec.existingIds(Contact, listOf(card())) }
        refused { DavFileCodec.existingIds(Event, listOf(calendar(event("SUMMARY:vertraulich")))) }
        assertTrue(DavFileCodec.existingIds(Event, emptyList()).isEmpty())
    }
}
