package org.schwier.leoposta

import java.io.IOException
import java.util.concurrent.CancellationException
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.*
import org.junit.Test

class DavSelectionTest {
    private val account = Account("reader@example.test", "fixture", "imap.example.test", "smtp.example.test")
    private val home = "https://dav.example.test/u/"
    private val source = DavLogin(home + "garden/", "reader", "fixture")
    private val other = source.copy(url = home + "household/")
    private val made = source.copy(url = home + "d7273c64-680f-422b-9dec-227279ab015b/")
    private val items = listOf(DavCollection(source.url, "Garden"), DavCollection(other.url, "Household"))
    private val directory = DavDirectory(items, listOf(home), items)
    private val options = DavChoices(source, source, DavKind.Task, directory)
    private val open = DavAction.Open(items.last())
    private val add = DavAction.Create(home, "Trips")
    private val row = DavResource("item.ics", "\"one\"", taskSamples().first().second)
    private val grant = DavAccess()
    private var selected: DavLogin? = source
    private var creates = 0
    private var reads = 0
    private var saves = 0

    private fun choose(
        choices: DavChoices = options, action: DavAction = open, create: () -> DavLogin = { made },
        read: (DavLogin) -> List<DavResource> = { listOf(row) }
    ) = choices.select(action, grant::checkActive, { selected }, { request ->
        assertSame(action, request)
        creates++
        create()
    }, { login ->
        reads++
        read(login)
    }, { next ->
        saves++
        selected = next
    })

    private fun report(rows: String): List<DavResource> {
        val body = """<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">$rows</d:multistatus>"""
        val http = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            check(request.method == "REPORT")
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(207).message("Multi-Status")
                .body(body.toResponseBody()).build()
        }
        return Dav.fetch(other, DavKind.Task, http)
    }

    private val good = """<d:response><d:href>ok.ics</d:href><d:propstat><d:prop><d:getetag>"v1"</d:getetag>
        <c:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VTODO
UID:one
SUMMARY:Example
END:VTODO
END:VCALENDAR
</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"""
    private val denied = """<d:response><d:href>hidden.ics</d:href><d:propstat>
        <d:prop><c:calendar-data/></d:prop><d:status>HTTP/1.1 403 Forbidden</d:status></d:propstat></d:response>"""

    @Test fun anOptionalFinalDescriptionDoesNotChangeTheContentsOfAReport() {
        val note = "<d:responsedescription>Fetched resources</d:responsedescription>"
        assertEquals("Example", report(good + note).single().document.field("SUMMARY"))
        assertTrue(report(note).isEmpty())
        for (invalid in listOf(denied + note, note + note, note + good, "<d:responsedescription>$good</d:responsedescription>",
            "<d:unrecognized/>", "<d:response/>" + note)) {
            assertThrows(IllegalArgumentException::class.java) { report(invalid) }
        }
    }

    @Test fun resourceReportsKeepTheirExistingCapacityAndDiscoveryKeepsItsOwnLimit() {
        fun xml(count: Int) = """<d:multistatus xmlns:d="DAV:">${"<d:response/>".repeat(count)}</d:multistatus>"""
        assertEquals(5000, DavDiscovery.report(xml(5000)).size)
        assertThrows(IllegalArgumentException::class.java) { DavDiscovery.report(xml(5001)) }
        assertThrows(IllegalArgumentException::class.java) { DavDiscovery.responses(xml(2001)) }
        assertThrows(IllegalArgumentException::class.java) { DavDiscovery.responses(xml(2001), documents = true) }
    }

    @Test fun failedPropertiesCannotMakeASelectionLookEmptyOrComplete() {
        assertTrue(report("").isEmpty())
        assertEquals("Example", report(good).single().document.field("SUMMARY"))
        for (incomplete in listOf(denied, good + denied, denied.replace("403 Forbidden", "200 OK"),
            good.replace("calendar-data", "address-data"),
            good.replace("<d:href>", "<d:status>HTTP/1.1 403 Forbidden</d:status><d:href>"),
            good + good, good.replace("ok.ics", "../other/ok.ics"))) {
            assertThrows(IllegalArgumentException::class.java) { choose { report(incomplete) } }
            assertEquals(source, selected)
            assertEquals(0, saves)
        }
    }

    @Test fun failedPropertiesAfterCreationCannotBeMistakenForAnEmptyList() {
        assertThrows(IllegalArgumentException::class.java) { choose(action = add) { report(denied) } }
        assertEquals(1, creates)
        assertEquals(0, saves)
        assertEquals(source, selected)
    }

    @Test fun onlyASuccessfulReadOfTheChosenCollectionReplacesTheDefault() {
        assertThrows(IOException::class.java) {
            choose { candidate ->
                assertEquals(source, selected)
                assertEquals(other, candidate)
                throw IOException()
            }
        }
        assertEquals(source, selected)
        val result = choose()
        assertEquals(other, selected)
        assertEquals(other, result.login)
        assertSame(row, result.rows.single())
        assertTrue(requireNotNull(result.steps).contains(row))
        assertEquals(2, reads)
        assertEquals(1, saves)
        assertEquals(0, creates)
    }

    @Test fun permissionDeniedOnOneHomeKeepsTheCurrentListAndOtherHomesAvailable() {
        val secondary = "https://dav.example.test/shared/"
        val tried = mutableListOf<String>()
        val allowed = """<d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
            <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>"""
        fun entry(href: String, data: String) =
            """<d:response><d:href>$href</d:href><d:propstat><d:prop>$data</d:prop>
                <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>"""
        fun options(code: Int): DavDirectory {
            val client = DavClient {
                OkHttpClient.Builder().addInterceptor { chain ->
                    val request = chain.request()
                    val address = request.url.toString()
                    tried.add(address)
                    val records = when (address) {
                        source.url -> entry(source.url, allowed +
                            "<c:calendar-home-set><d:href>$home</d:href><d:href>$secondary</d:href></c:calendar-home-set>")
                        secondary -> entry(secondary, "<d:resourcetype><d:collection/></d:resourcetype>") +
                            entry("open/", allowed)
                        home -> ""
                        else -> error("Unexpected location")
                    }
                    val body = """<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">$records</d:multistatus>"""
                    Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (address == home) code else 207)
                        .message("Collection").body(body.toResponseBody()).build()
                }
            }
            return client.choices(source, source, DavKind.Task, grant::checkActive).directory
        }
        val choices = options(403)
        assertTrue(choices.incomplete)
        assertEquals(listOf(source.url, home, secondary), tried)
        assertEquals(listOf(secondary), choices.homes)
        assertEquals(listOf(source.url, secondary + "open/"), choices.collections.map { it.url })
        assertFalse(validTaskName(choices, home, "Trips"))
        assertTrue(validTaskName(choices, secondary, "Trips"))
        for (code in listOf(401, 302, 503)) {
            tried.clear()
            assertThrows(IllegalStateException::class.java) { options(code) }
            assertEquals(listOf(source.url, home), tried)
        }
    }

    @Test fun directTaskSetupDoesNotDependOnPermissionToBrowseTheParent() {
        val listing = """<d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
            <d:response><d:href>${source.url}</d:href><d:propstat><d:prop>
            <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
            <c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
            <c:calendar-home-set><d:href>$home</d:href></c:calendar-home-set>
            <d:displayname>Garden</d:displayname>
            </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>"""
        var requests = 0
        val client = DavClient {
            OkHttpClient.Builder().addInterceptor { chain ->
                val request = chain.request()
                check(request.method == "PROPFIND")
                requests++
                val allowed = request.url.toString() == source.url && request.header("Depth") == "0"
                Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(if (allowed) 207 else 403)
                    .message("Collection").body((if (allowed) listing else "").toResponseBody()).build()
            }
        }
        val choices = client.choices(source, null, DavKind.Task, grant::checkActive)
        assertEquals(listOf(items.first()), choices.directory.collections)
        assertTrue(choices.directory.homes.isEmpty())
        assertEquals(1, requests)
        assertThrows(IllegalStateException::class.java) {
            client.choices(source, source, DavKind.Task, grant::checkActive)
        }
        assertEquals(3, requests)
    }

    @Test fun unlistedAndForeignChoicesAreRejectedBeforeReading() {
        val missing = DavCollection(home + "missing/", "Household")
        assertThrows(IllegalArgumentException::class.java) { choose(action = DavAction.Open(missing)) }
        val foreign = DavCollection("https://elsewhere.example.test/other/", "Household")
        val fake = DavDirectory(listOf(foreign), listOf(home), emptyList())
        val choices = DavChoices(source, source, DavKind.Contact, fake)
        assertThrows(IllegalArgumentException::class.java) { choose(choices, DavAction.Open(foreign)) }
        assertThrows(IllegalArgumentException::class.java) { choose(choices, add) }
        assertThrows(IllegalArgumentException::class.java) { choose(action = DavAction.Create(home, "Garden")) }
        assertThrows(IllegalArgumentException::class.java) { choose(action = DavAction.Create(home + "wrong/", "Trips")) }
        assertEquals(0, creates + reads + saves)
    }

    @Test fun aChangedLoginDuringTheReadOrBeforeCreationCannotBeReplaced() {
        assertThrows(IllegalStateException::class.java) {
            choose {
                selected = source.copy(password = "changed")
                emptyList()
            }
        }
        assertThrows(IllegalStateException::class.java) { choose(action = add) }
        assertThrows(IllegalArgumentException::class.java) { DavChoices(source, other, DavKind.Contact, directory) }
        assertEquals(1, reads)
        assertEquals(0, saves + creates)
        assertEquals("changed", selected?.password)
    }

    @Test fun lockingDuringTheReadStopsSavingAndLaterNetworkRequests() {
        assertThrows(CancellationException::class.java) {
            choose {
                grant.revoke()
                emptyList()
            }
        }
        assertThrows(CancellationException::class.java) { choose(action = add) }
        assertEquals(1, reads)
        assertEquals(0, saves + creates)
        assertEquals(source, selected)
    }

    @Test fun creatingTheFirstListDoesNotRequireAPreviousSelection() {
        selected = null
        val setup = DavChoices(source.copy(url = home), null, DavKind.Task,
            DavDirectory(emptyList(), listOf(home), emptyList()))
        val result = choose(setup, add) {
            assertEquals(made, it)
            assertNull(selected)
            emptyList()
        }
        assertEquals(made, selected)
        assertTrue(result.rows.isEmpty())
        assertEquals(1, creates)
        assertEquals(1, reads)
        assertEquals(1, saves)
    }

    @Test fun aCreatedListMustBeANewEmptyChildAtTheChosenHome() {
        for (invalid in listOf(other, made.copy(url = home + "x/y/"), made.copy(user = "different"),
            made.copy(url = "https://elsewhere.example.test/u/list/"))) {
            assertThrows(IllegalArgumentException::class.java) { choose(action = add, create = { invalid }) }
        }
        assertEquals(0, reads)
        assertThrows(IllegalArgumentException::class.java) { choose(action = add) }
        assertEquals(1, reads)
        assertEquals(0, saves)
        assertEquals(source, selected)
    }

    @Test fun unknownCreationAndFailedVerificationAreNotReplayed() = runBlocking {
        val session = DavSelectionSession()
        for (beforeRead in listOf(true, false)) {
            try {
                session.submit(account, source, add) {
                    assertTrue(session.busy)
                    assertNull(session.submit(account, source, open) { "Repeated selection" })
                    choose(action = add, create = {
                        if (beforeRead) throw IOException()
                        made
                    }) { throw IOException() }
                }
                fail("Expected provider failure")
            } catch (_: IOException) {
                assertFalse(session.busy)
            }
            val review = requireNotNull(session.pending(account, other, home))
            assertNull(session.pending(account, source, home + "other/"))
            assertNull(session.pending(account, source.copy(user = "another"), home))
            assertNull(session.submit(account, other, add) { "Repeated creation" })
            assertEquals("checked", session.submit(account, source, open) { "checked" })
            session.confirm(review)
            assertNull(session.pending(account, source, home))
        }
        assertEquals(2, creates)
        assertEquals(1, reads)
        assertEquals(0, saves)
    }

    @Test fun lockAfterCreationInterruptsVerificationAndRecordsTheUncertainList() = runBlocking {
        val session = DavSelectionSession()
        try {
            session.submit(account, source, add) {
                choose(action = add, create = { grant.revoke(); made })
            }
            fail("Expected interruption")
        } catch (_: CancellationException) {
            assertFalse(session.busy)
        }
        assertNotNull(session.pending(account, source, home))
        assertEquals(1, creates)
        assertEquals(0, reads + saves)
    }
}
