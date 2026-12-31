package org.schwier.leoposta

import java.io.IOException
import java.util.concurrent.CancellationException
import okhttp3.Request
import okio.Buffer
import org.junit.Assert.*
import org.junit.Test

class DavFileRemoteTest {
    private val book = DavLogin("https://dav.example.test/books/a/", "reader", "fixture")
    private val kind = DavKind.Contact
    private val card = "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:c-one\r\nFN:Test Grün\r\nEND:VCARD\r\n"
    private val self = response(book.url, "<d:resourcetype><d:collection/></d:resourcetype>")
    private val listed = response("old.vcf", "<d:resourcetype/><d:getetag>\"v1\"</d:getetag>")
    private val data = response("/books/a/old.vcf", "<d:getetag>\"v1\"</d:getetag><c:address-data>$card</c:address-data>")

    private fun response(href: String, props: String) =
        """<d:response><d:href>$href</d:href><d:propstat><d:prop>$props</d:prop>
            <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"""

    private fun xml(body: String) =
        """<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:carddav">$body</d:multistatus>"""

    private fun remote(list: String = self + listed, report: String = data, write: (Request) -> Unit = { fail() }) =
        DavFileRemote(book, kind) { request ->
            when (request.method) {
                "PROPFIND", "REPORT" -> {
                    assertEquals("1", request.header("Depth"))
                    assertEquals(book.url, request.url.toString())
                    xml(if (request.method == "PROPFIND") list else report)
                }
                "PUT" -> {
                    write(request)
                    ""
                }
                else -> error("Unexpected request")
            }
        }

    private fun batch(vararg keys: String) = DavFileCodec.parse(kind,
        keys.joinToString("") { card.replace("c-one", it) }.toByteArray())

    @Test fun liveExportRequiresCompleteMatchingSnapshot() {
        assertEquals(card, remote().export().decodeToString())
        for (invalid in listOf(
            remote(self, ""), remote("", ""), remote(listed), remote(report = ""),
            remote(self + listed + listed), remote(report = data + data),
            remote(report = data.replace("v1", "v2")),
            remote(report = data.replace("200 OK", "404 Not Found")),
            remote(report = data.replace("old.vcf", "other.vcf")),
            remote(report = data.replace("address-data", "calendar-data")),
            remote(report = data.replace("\"v1\"", "W/\"v1\"")),
            remote(self + listed.replace("old.vcf", "../b/old.vcf")),
            remote(report = data.replace("/books/a/old.vcf", "https://other.example.test/books/a/old.vcf")),
            remote(report = data.replace("<d:href>", "<d:href>old.vcf</d:href><d:href>")),
            remote(report = data.replace("FN:", "<d:href/>FN:")),
            remote(report = data + "<d:response><d:status>HTTP/1.1 507 Full</d:status></d:response>")
        )) assertThrows(IllegalArgumentException::class.java) { invalid.export() }
    }

    @Test fun rejectsIncompleteSnapshotBeforeCreatingAnything() {
        assertThrows(IllegalArgumentException::class.java) { remote(report = "").preview(batch("new")) }
        assertThrows(IllegalArgumentException::class.java) { DavFileRemote(book, DavKind.Task) }
        assertThrows(IllegalArgumentException::class.java) { DavFileRemote(book.copy(url = "http://dav.example.test/book/"), kind) }
    }

    @Test fun largePropertiesArePreservedWithoutPermittingLargeMetadata() {
        val photo = "PHOTO;ENCODING=b:" + "A".repeat(9000)
        val large = remote(report = data.replace("FN:", "$photo\r\nFN:")).export().decodeToString()
        assertTrue(unfoldDav(large).contains(photo))
        assertThrows(IllegalArgumentException::class.java) {
            remote(report = data.replace("old.vcf", "a".repeat(9000))).export()
        }
    }

    @Test fun v4PhotoDelimitersAreProtectedBeforeUpload() {
        val raw = card.replace("c-one", "c-photo").replace("END:VCARD",
            "PHOTO:data:image/jpeg;base64,/9j/2Q==\r\nEND:VCARD")
        val writes = mutableListOf<Request>()
        val remote = remote { writes += it }
        val plan = remote.preview(DavFileCodec.parse(kind, raw.toByteArray()))
        assertEquals(1, remote.submit(plan).imported)
        val write = writes.single()
        assertEquals("*", write.header("If-None-Match"))
        val content = Buffer().also { requireNotNull(write.body).writeTo(it) }.readUtf8()
        assertTrue("PHOTO:data:image/jpeg\\;base64\\,/9j/2Q==" in unfoldDav(content))
    }

    @Test fun conditionalCreationIgnoresFilenamesAndExistingUids() {
        val writes = mutableListOf<Request>()
        val remote = remote { writes += it }
        val plan = remote.preview(batch("c-one", "../untrusted?value", "../untrusted?value"))
        assertEquals(1, plan.count)
        assertEquals(2, plan.skipped)
        assertEquals(0, plan.rejected)
        assertTrue(writes.isEmpty())
        val result = remote.submit(plan)
        assertEquals(1, result.imported)
        assertEquals(2, result.skipped)
        assertFalse(result.uncertain)
        val write = writes.single()
        assertEquals("*", write.header("If-None-Match"))
        assertNull(write.header("If-Match"))
        assertTrue(write.url.encodedPath.matches(Regex("/books/a/[a-zA-Z0-9_-]+[.]vcf")))
        assertNull(write.url.query)
        val content = Buffer().also { requireNotNull(write.body).writeTo(it) }.readUtf8()
        assertTrue(content.contains("UID:../untrusted?value"))
        assertThrows(IllegalStateException::class.java) { remote.submit(plan) }
    }

    @Test fun onlyOriginalOwnerMayConfirmAndNewServerEntriesAreSkipped() {
        var before = true
        val remote = DavFileRemote(book, kind) { request ->
            when (request.method) {
                "PROPFIND" -> xml(if (before) self else self + listed)
                "REPORT" -> xml(if (before) "" else data)
                else -> error("No write expected")
            }
        }
        val plan = remote.preview(batch("c-one"))
        assertEquals(1, plan.count)
        assertThrows(IllegalArgumentException::class.java) { remote().submit(plan) }
        before = false
        val result = remote.submit(plan)
        assertEquals(1, result.skipped)
        assertEquals(0, result.imported)
        assertFalse(result.uncertain)
    }

    @Test fun lostResponseStopsBatchAndDoesNotRetry() {
        var writes = 0
        val remote = remote(self, "") {
            writes++
            if (writes == 2) throw IOException("No response")
        }
        val result = remote.submit(remote.preview(batch("one", "two", "three")))
        assertEquals(1, result.imported)
        assertEquals(2, writes)
        assertTrue(result.uncertain)
    }

    @Test fun cancellationStopsSubsequentWrites() {
        var writes = 0
        val remote = remote(self, "") { writes++ }
        val plan = remote.preview(batch("one", "two"))
        assertThrows(CancellationException::class.java) {
            remote.submit(plan) { if (writes == 1) throw CancellationException() }
        }
        assertEquals(1, writes)
    }
}
