package org.schwier.leoposta

import java.io.File
import java.util.UUID
import javax.xml.parsers.DocumentBuilderFactory
import okhttp3.HttpUrl.Companion.toHttpUrl
import okio.Buffer
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TaskListRequestTest {
    private val login = DavLogin("https://dav.example.test:8443/path/start/", "reader", "fixture")
    private val home = "https://dav.example.test:8443/home/My%20Lists/"
    private val other = "https://dav.example.test:8443/shared/"
    private val calendar = DavCollection(home + "events/", "Meetings")
    private val tasks = DavCollection(home + "open/", "Bücher")
    private val dir = DavDirectory(listOf(tasks), listOf(home, other), listOf(calendar, tasks))
    private val id = UUID.fromString("c1401beb-31e7-48aa-b0b8-354858b55be3")

    @Test fun listNameIsDisplayTextOnOneNewVtodoFolder() {
        val file = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
            .map { it.resolve("docs/contracts/dav-selection.json") }.first { it.isFile }
        val example = JSONObject(file.readText())
        assertEquals(1, example.getInt("version"))
        val label = example.getString("name")
        assertTrue(validTaskName(dir, home, label))
        val request = taskListRequest(login, dir, home, " $label ", id)
        assertEquals("MKCALENDAR", request.method)
        assertEquals((home + id + "/").toHttpUrl(), request.url)
        assertEquals("*", request.header("If-None-Match"))
        assertNull(request.header("Authorization"))
        val body = requireNotNull(request.body)
        assertTrue(body.isOneShot())
        val content = Buffer()
        body.writeTo(content)
        val xml = content.readUtf8()
        assertTrue(xml.contains("&amp;") && xml.contains("&lt;"))
        val factory = DocumentBuilderFactory.newInstance().apply {
            isNamespaceAware = true
            setFeature("http://apache.org/xml/features/disallow-doctype-decl", true)
        }
        val root = factory.newDocumentBuilder().parse(xml.byteInputStream()).documentElement
        val cal = "urn:ietf:params:xml:ns:caldav"
        assertEquals(cal, root.namespaceURI)
        assertEquals("mkcalendar", root.localName)
        assertEquals(label, root.getElementsByTagNameNS("DAV:", "displayname").item(0).textContent)
        val declarations = root.getElementsByTagNameNS(cal, "comp")
        assertEquals(1, declarations.length)
        assertEquals("VTODO", declarations.item(0).attributes.getNamedItem("name").nodeValue)
    }

    @Test fun displayTextNeverChoosesTheDestinationOrConflictsWithAnotherCalendar() {
        for (text in listOf("Meetings", "  meetings  ", "Bücher", "BU\u0308CHER", "", "    ", "a".repeat(201),
            "two\nlines", "\rName", "a\u0000b", "\u202eText", "a\u2067b", "\ufffe", "\uffff", "\ud800", "\udfff")) {
            assertFalse(validTaskName(dir, home, text))
            assertThrows(IllegalArgumentException::class.java) { taskListRequest(login, dir, home, text, id) }
        }
        assertTrue(validTaskName(dir, other, "Meetings"))
        for (label in listOf("📕".repeat(100), "x".repeat(200), "../foo/?#/", " x & \"y\" ")) {
            assertTrue(validTaskName(dir, home, label))
            assertEquals(home + id + "/", taskListRequest(login, dir, home, label, id).url.toString())
        }
    }

    @Test fun theHomeMustBeAnAdvertisedDirectoryOnTheLoginOrigin() {
        assertFalse(validTaskName(dir, home + "guess/", "Available"))
        assertThrows(IllegalArgumentException::class.java) { taskListRequest(login, dir, home + "guess/", "Available", id) }
        for (base in listOf("https://different.example.test/", "http://dav.example.test:8443/",
                "https://dav.example.test/home/", home.dropLast(1), home + "../", home + "%252f/",
                home + "query/?q=1", home + "#fragment", home + "x".repeat(4034) + "/")) {
            val changed = DavDirectory(emptyList(), listOf(base), emptyList())
            assertThrows(IllegalArgumentException::class.java) { taskListRequest(login, changed, base, "Available", id) }
        }
    }
}
