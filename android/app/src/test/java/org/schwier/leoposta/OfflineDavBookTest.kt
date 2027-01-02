package org.schwier.leoposta

import java.io.File
import java.util.UUID
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class OfflineDavBookTest {
    private val contract = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/dav-offline.json") }
        .first { it.isFile }.readText().let(::JSONObject)

    private val url = "https://dav.example.test/books/people/"
    private val book = OfflineDavBook(url, DavKind.Contact)
    private val contact = contract.getJSONObject("contact")
    private val file = contact.getString("file")
    private val path = Dav.child(url, file).toString()
    private val title = contact.getString("title")
    private val notes = contact.getString("notes")
    private val edited = contact.getString("edited")
    private val newNotes = contact.getString("newNotes")
    private val tag = "\"v1\""

    private fun resource(
        href: String = file,
        uid: String = contact.getString("uid"),
        name: String = title,
        memo: String = notes,
        etag: String = tag,
        extra: String = contract.getString("extra")
    ): DavResource {
        val raw = listOf("BEGIN:VCARD", "VERSION:3.0", "UID:$uid", "FN;LANGUAGE=de:$name", "NOTE:$memo",
            "EMAIL:" + contact.getString("email"), extra, "END:VCARD").joinToString("\r\n", postfix = "\r\n")
        return DavResource(href, etag, DavDocument(raw, DavKind.Contact))
    }

    private fun calendar(kind: DavKind, extra: String = "", method: String = ""): DavResource {
        val row = contract.getJSONObject(if (kind == DavKind.Event) "event" else "task")
        val lines = mutableListOf("BEGIN:VCALENDAR", "VERSION:2.0", method, "BEGIN:" + kind.component,
            "UID:" + row.getString("uid"), "SUMMARY;LANGUAGE=de:" + row.getString("title"),
            "DTSTART:20260610T100000Z", contract.getString("extra"))
        if (row.has("notes")) lines.add("DESCRIPTION:" + row.getString("notes"))
        if (kind == DavKind.Task) lines.add("STATUS:NEEDS-ACTION")
        lines.addAll(listOf(extra, "END:" + kind.component, "END:VCALENDAR"))
        val raw = lines.filter(String::isNotEmpty).joinToString("\r\n", postfix = "\r\n")
        return DavResource(row.getString("file"), tag, DavDocument(raw, kind))
    }

    private fun initial() = book.refresh(null, listOf(resource()), 100L)

    private fun pending() = book.edit(initial(), path, edited, notes)

    private fun rejected(action: () -> Unit) {
        assertThrows(IllegalArgumentException::class.java) { action() }
    }

    @Test fun sharedExamplesPreserveParametersAndUnknownMetadataForEveryKind() {
        assertEquals(1, contract.getInt("version"))
        for (kind in DavKind.entries) {
            val row = contract.getJSONObject(kind.name.lowercase())
            val base = "https://dav.example.test/" + row.getString("slug") + "/"
            val domain = OfflineDavBook(base, kind)
            val item = if (kind == DavKind.Contact) resource() else calendar(kind)
            val key = Dav.child(base, item.href).toString()
            val original = domain.refresh(null, listOf(item), 5L)
            assertEquals(key, original.resources.single().href)
            assertTrue(domain.canEdit(original, key))
            assertEquals(if (kind == DavKind.Contact) "FN" else "SUMMARY", domain.titleKey)
            assertEquals(if (kind == DavKind.Contact) "NOTE" else "DESCRIPTION", domain.notesKey)
            val next = domain.edit(original, key, row.getString("edited"), row.optString("newNotes"))
            val change = next.changes.single()
            assertEquals(row.getString("uid"), change.uid)
            assertEquals(key, change.path)
            assertEquals(tag, change.etag)
            assertEquals(row.getString("title"), change.baseTitle)
            assertEquals(row.optString("notes"), change.baseNotes)
            assertEquals(OfflineMark.Ready, change.mark)
            val fields = domain.fields(change)
            assertEquals(row.getString("edited"), fields[domain.titleKey])
            assertEquals(if (row.has("newNotes")) 2 else 1, fields.size)
            val saved = DavDocument(item.document.render(fields), kind)
            assertEquals(row.getString("uid"), saved.field("UID"))
            assertEquals(row.optString("newNotes"), saved.field(domain.notesKey))
            assertTrue(saved.property(domain.titleKey).startsWith(domain.titleKey + ";LANGUAGE=de:"))
            assertTrue(contract.getString("extra") in saved.raw)
            assertEquals(item.document.raw, next.resources.single().document.raw)
            if (kind == DavKind.Event) {
                val remote = item.document.raw.replace(row.getString("title"), row.getString("remote"))
                val conflict = domain.refresh(next, listOf(DavResource(key, "\"v2\"", DavDocument(remote, kind))), 6L)
                assertEquals(OfflineMark.Conflict, conflict.changes.single().mark)
                assertEquals(row.getString("remote"), conflict.resources.single().document.field("SUMMARY"))
            }
        }
    }

    @Test fun localEditsReplaceOnlyChangedFieldsAndRevertingClearsTheDraft() {
        val base = initial()
        assertTrue(book.edit(base, path, title, notes).changes.isEmpty())
        val first = book.edit(base, path, edited, notes)
        assertNull(first.changes.single().notes)
        assertEquals(mapOf("FN" to edited), book.fields(first.changes.single()))
        val second = book.edit(first, path, title, newNotes)
        val change = second.changes.single()
        assertNull(change.title)
        assertEquals(mapOf("NOTE" to newNotes), book.fields(change))
        assertEquals(notes, change.baseNotes)
        assertEquals(title, change.baseTitle)
        assertEquals(tag, change.etag)
        val cleared = book.edit(second, path, title, "")
        assertEquals(mapOf("NOTE" to ""), book.fields(cleared.changes.single()))
        assertTrue(book.edit(cleared, path, title, notes).changes.isEmpty())
        assertTrue(base.changes.isEmpty())
        assertEquals(100L, second.refreshedAt)
        assertEquals(4, listOf(base, first, second, cleared).map { it.revision }.distinct().size)
        for (record in listOf(base, second, change, book)) {
            for (secret in listOf(url, title, newNotes, tag, contact.getString("email"))) {
                assertFalse(record.toString().contains(secret))
            }
        }
    }

    @Test fun verificationBlocksReplayUntilFreshEvidenceIsAvailable() {
        val ready = pending()
        val marked = book.verifying(ready, path)
        assertEquals(OfflineMark.Verify, marked.changes.single().mark)
        assertNotEquals(ready.revision, marked.revision)
        val reopened = book.checked(marked)
        assertEquals(OfflineMark.Verify, reopened.changes.single().mark)
        rejected { book.verifying(reopened, path) }
        rejected { book.edit(reopened, path, "Other", notes) }
        val unsent = book.refresh(reopened, listOf(resource()), 101L)
        assertEquals(OfflineMark.Ready, unsent.changes.single().mark)
        assertEquals(101L, unsent.refreshedAt)
        assertNotEquals(reopened.revision, unsent.revision)
        val accepted = resource(name = edited, memo = "Other notes", etag = "\"v2\"")
        for (copy in listOf(ready, reopened)) {
            val confirmed = book.refresh(copy, listOf(accepted), 102L)
            assertTrue(confirmed.changes.isEmpty())
            assertEquals("Other notes", confirmed.resources.single().document.field("NOTE"))
            rejected { book.verifying(confirmed, path) }
            assertTrue(book.refresh(confirmed, listOf(accepted), 103L).changes.isEmpty())
        }
    }

    @Test fun missingMovedOrChangedOriginalCannotBeWrittenOrSilentlyRebased() {
        val ready = pending()
        val snapshots = listOf(emptyList(), listOf(resource(href = "moved.vcf")), listOf(resource(uid = "different", name = edited)),
            listOf(resource(etag = "\"v2\"")), listOf(resource(name = "Changed")), listOf(resource(memo = "Changed")),
            listOf(resource(), resource(href = "duplicate.vcf")))
        for (rows in snapshots) {
            val conflict = book.refresh(ready, rows, 102L)
            val change = book.checked(conflict).changes.single()
            assertEquals(OfflineMark.Conflict, change.mark)
            assertEquals(edited, change.title)
            assertEquals(title, change.baseTitle)
            assertEquals(notes, change.baseNotes)
            assertEquals(tag, change.etag)
            assertFalse(book.canEdit(conflict, path))
            rejected { book.verifying(conflict, path) }
            rejected { book.edit(conflict, path, edited, newNotes) }
            val discarded = book.discard(conflict, path)
            assertTrue(discarded.changes.isEmpty())
            assertEquals(rows.map { it.document.raw }, discarded.resources.map { it.document.raw })
            assertNotEquals(conflict.revision, discarded.revision)
        }
    }

    @Test fun duplicateUidsRemainReadableButCannotBeEdited() {
        val other = resource(href = "other.vcf")
        val snapshot = book.refresh(null, listOf(resource(), other), 1L)
        assertEquals(2, snapshot.resources.size)
        for (item in snapshot.resources) {
            assertEquals(title, item.document.field("FN"))
            assertFalse(book.canEdit(snapshot, item.href))
            rejected { book.edit(snapshot, item.href, edited, notes) }
        }
    }

    @Test fun ambiguousTextSchedulingAndExceptionsAreReadOnly() {
        val raw = resource().document.raw
        for (body in listOf(raw.replace("UID:erika", ""), raw.replace("UID:erika", "UID:erika\r\nUID:other"),
            raw.replace("FN;", "FN:Other\r\nFN;"), raw.replace("NOTE:", "NOTE:Other\r\nNOTE:"),
            raw.replace("FN;", "FN;ENCODING=QUOTED-PRINTABLE;"), raw.replace("NOTE:", "NOTE;VALUE=URI:"))) {
            val copy = book.refresh(null, listOf(DavResource(file, tag, DavDocument(body, DavKind.Contact))), 1L)
            assertFalse(book.canEdit(copy, path))
            rejected { book.edit(copy, path, edited, notes) }
        }
        val events = OfflineDavBook(url, DavKind.Event)
        val event = calendar(DavKind.Event)
        val ambiguous = event.document.raw.replace("SUMMARY;", "SUMMARY;X-LABEL=\"a:b\";")
        for (record in listOf(calendar(DavKind.Event, "ORGANIZER:mailto:host@example.test"),
            calendar(DavKind.Event, "ATTENDEE:mailto:guest@example.test"), calendar(DavKind.Event, method = "METHOD:REQUEST"),
            calendar(DavKind.Event, "RECURRENCE-ID:20260610T100000Z"),
            DavResource(event.href, tag, DavDocument(ambiguous, DavKind.Event)))) {
            val copy = events.refresh(null, listOf(record), 1L)
            assertFalse(events.canEdit(copy, copy.resources.single().href))
        }
    }

    @Test fun canonicalPathsStrongTagsAndDocumentKindsAreRequired() {
        val base = initial()
        assertEquals(path, base.resources.single().href)
        rejected { book.refresh(base, listOf(resource(), resource(href = path)), 2L) }
        for (bad in listOf("../other.vcf", "nested/x.vcf", "https://else.example.test/books/people/x.vcf",
            "/other/x.vcf", "one.vcf?x", "one.vcf#x", "a%2fb.vcf")) {
            rejected { book.refresh(base, listOf(resource(href = bad)), 2L) }
        }
        for (readOnly in listOf("", "W/\"weak\"")) {
            val view = book.refresh(base, listOf(resource(etag = readOnly)), 2L)
            assertEquals(title, view.resources.single().document.field("FN"))
            assertFalse(book.canEdit(view, path))
            rejected { book.edit(view, path, edited, notes) }
        }
        for (bad in listOf("*", "not-quoted", "\"value\"\r\n", "W/not-a-tag")) {
            rejected { book.refresh(base, listOf(resource(etag = bad)), 2L) }
        }
        rejected { book.refresh(base, listOf(calendar(DavKind.Task)), 2L) }
        rejected { book.edit(base, url + "missing.vcf", edited, notes) }
        assertEquals(path, base.resources.single().href)
        assertEquals(100L, base.refreshedAt)
    }

    @Test fun validatesUtf16LengthsControlsAndUnicodeWithoutTruncation() {
        val base = initial()
        val longTitle = "🙂".repeat(128)
        val longNotes = "x".repeat(8190) + "\nö"
        val change = book.edit(base, path, longTitle, longNotes).changes.single()
        assertEquals(longTitle, change.title)
        assertEquals(longNotes, change.notes)
        for (bad in listOf("\u0000", "\t", "\r", "\u007f", "\u0085", "\uD800", "\uDFFF", "\uD800a")) {
            rejected { book.edit(base, path, title + bad, notes) }
            rejected { book.edit(base, path, title, notes + bad) }
        }
        rejected { book.edit(base, path, "a\nb", notes) }
        rejected { book.edit(base, path, longTitle + "a", notes) }
        rejected { book.edit(base, path, title, longNotes + "x") }
    }

    @Test fun checkedRejectsForgedBaseMarkRevisionAndTimestamp() {
        val ready = pending()
        val source = ready.changes.single()
        fun checked(change: OfflineChange) {
            book.checked(OfflineDavCopy(ready.revision, ready.refreshedAt, ready.resources, listOf(change)))
        }
        for (mark in listOf(OfflineMark.Ready, OfflineMark.Verify)) {
            fun altered(uid: String = source.uid, etag: String = tag, baseTitle: String = title, baseNotes: String = notes,
                        name: String? = edited, memo: String? = null) =
                OfflineChange(path, uid, etag, baseTitle, baseNotes, name, memo, mark)
            rejected { checked(altered(uid = "different")) }
            rejected { checked(altered(etag = "\"v2\"")) }
            rejected { checked(altered(baseTitle = "Different")) }
            rejected { checked(altered(baseNotes = "Different")) }
            rejected { checked(altered(name = null)) }
            rejected { checked(altered(name = title)) }
            rejected { checked(altered(name = "a".repeat(257))) }
            rejected { checked(altered(memo = "\uD800")) }
        }
        rejected { book.checked(OfflineDavCopy(ready.revision, 1L, ready.resources, listOf(source, source))) }
        for (bad in listOf(UUID(0, 0), UUID.nameUUIDFromBytes(byteArrayOf(1)), UUID(0x4000L, 0L))) {
            rejected { book.checked(OfflineDavCopy(bad, 1L, ready.resources, ready.changes)) }
        }
        for (bad in listOf(0L, -1L)) {
            rejected { book.refresh(null, emptyList(), bad) }
            rejected { book.checked(OfflineDavCopy(ready.revision, bad, ready.resources, ready.changes)) }
        }
        assertEquals(4, ready.revision.version())
        assertEquals(2, ready.revision.variant())
    }

    @Test fun resourceAndPendingLimitsDoNotEvictEarlierChanges() {
        val resources = List(5001) { resource(href = "item$it.vcf", uid = "item$it") }
        assertEquals(5000, book.refresh(null, resources.take(5000), 1L).resources.size)
        rejected { book.refresh(null, resources, 1L) }
        val base = book.refresh(null, resources.take(101), 1L)
        val drafts = base.resources.map {
            OfflineChange(it.href, it.document.field("UID"), it.etag, title, notes, edited, null, OfflineMark.Ready)
        }
        val full = book.checked(OfflineDavCopy(base.revision, 1L, base.resources, drafts.take(100)))
        rejected { book.checked(OfflineDavCopy(base.revision, 1L, base.resources, drafts)) }
        rejected { book.edit(full, base.resources.last().href, edited, notes) }
        val changed = book.edit(full, base.resources.first().href, edited, newNotes)
        assertEquals(100, changed.changes.size)
        val discarded = book.discard(changed, base.resources.first().href)
        assertEquals(99, discarded.changes.size)
        assertEquals(100, book.edit(discarded, base.resources.last().href, edited, notes).changes.size)
    }
}
