package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class OfflineDavListingTest {
    private val book = OfflineDavBook("https://dav.example.test/books/people/", DavKind.Contact)
    private val path = book.url + "entry.vcf"
    private val other = book.url + "extra.vcf"

    private fun contact(href: String = path, name: String = "Erika", uid: String = "one", tag: String = "one") =
        DavResource(href, "\"" + tag + "\"", DavDocument(listOf(
            "BEGIN:VCARD", "VERSION:3.0", "UID:$uid", "FN:$name", "NOTE:Morning",
            "EMAIL:first@example.test", "EMAIL:second@example.test", "X-LEO-KEEP:hidden", "END:VCARD"
        ).joinToString("\r\n", postfix = "\r\n"), DavKind.Contact))

    private fun pending(): OfflineDavCopy {
        val copy = book.refresh(null, listOf(contact(other, "A new name", "two"), contact()), 100)
        return book.edit(copy, path, "Zürich", "Evening")
    }

    @Test fun lookupUsesTheLocalTextAndVisibleFieldsWithoutIndexingPrivateExtensions() {
        val listing = OfflineDavListing(book, pending())
        assertEquals(listOf(path, other), listing.search("").map { it.path })
        val item = listing.search(" ZÜRICH ").single()
        assertEquals("Zürich", item.title)
        assertEquals("Evening", item.notes)
        assertEquals(OfflineMark.Ready, item.change?.mark)
        assertSame(item, listing.search("evening").single())
        assertSame(item, listing.find(path))
        assertEquals(other, listing.search("Morning").single().path)
        assertEquals(2, listing.search("Second@example").size)
        assertTrue(listing.search("hidden").isEmpty())
        assertTrue(listing.search("Erika").isEmpty())
        assertFalse(item.toString().contains(item.title))
        assertFalse(listing.toString().contains("example"))
    }

    @Test fun changedAndMissingServerVersionsKeepTheDraftReadableAndDistinct() {
        for (replacement in listOf(contact(name = "Later", tag = "new"), contact(name = "Replacement", uid = "new"), null)) {
            val revised = book.refresh(pending(), listOfNotNull(replacement), 101)
            val listing = OfflineDavListing(book, revised)
            val row = listing.search("").single()
            assertEquals(path, row.path)
            assertEquals(OfflineMark.Conflict, row.change?.mark)
            assertEquals("Zürich", row.title)
            assertEquals("Evening", row.notes)
            assertEquals(replacement?.document?.field("FN"), row.server?.field("FN"))
            assertTrue(row.details.isEmpty())
            if (replacement != null) assertSame(row, listing.search(replacement.document.field("FN")).single())
            assertSame(row, listing.search("Evening").single())
            assertFalse(book.canEdit(revised, path))
            val restored = OfflineDavListing(book, book.discard(revised, path))
            assertEquals(replacement?.document?.field("FN"), restored.find(path)?.title)
        }
    }

    @Test fun localEditsUseTheOriginalNotesWhenOnlyTheTitleChanged() {
        val original = book.refresh(null, listOf(contact()), 100)
        val changed = book.edit(original, path, "Next", "Morning")
        val revised = book.refresh(changed, listOf(contact(tag = "next").let {
            DavResource(path, it.etag, DavDocument(it.document.raw.replace("NOTE:Morning", "NOTE:Later"), DavKind.Contact))
        }), 101)
        val row = OfflineDavListing(book, revised).search("").single()
        assertEquals("Morning", row.notes)
        assertEquals("Later", row.server?.field("NOTE"))
        assertEquals(OfflineMark.Conflict, row.change?.mark)
    }

    @Test fun eventsAndTasksExposeDatesAndLocationsWithoutSearchingTheWireFormat() {
        for (kind in listOf(DavKind.Event, DavKind.Task)) {
            val collection = OfflineDavBook("https://dav.example.test/events/", kind)
            val body = listOf("BEGIN:VCALENDAR", "VERSION:2.0", "BEGIN:" + kind.component,
                "UID:wire-private-uid", "SUMMARY:Planning", "DTSTART:20261201T090000Z",
                "DUE:20261202T090000Z", "DESCRIPTION:Review", "LOCATION:Berlin",
                "END:" + kind.component, "END:VCALENDAR").joinToString("\r\n", postfix = "\r\n")
            val resource = DavResource("item.ics", "\"one\"", DavDocument(body, kind))
            val listing = OfflineDavListing(collection, collection.refresh(null, listOf(resource), 99))
            val item = listing.search("Review").single()
            assertEquals("Planning", item.title)
            assertEquals("Review", item.notes)
            assertSame(item, listing.search(if (kind == DavKind.Task) "2026-12-02" else "Berlin").single())
            assertTrue(listing.search("wire-private").isEmpty())
            assertTrue(item.details.isNotEmpty())
            assertNull(item.server)
        }
    }
}
