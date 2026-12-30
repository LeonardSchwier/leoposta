package org.schwier.leoposta

import java.io.File
import okhttp3.HttpUrl.Companion.toHttpUrl
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class DavContractTest {
    private val contract = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/dav-collections.json") }
        .first { it.isFile }.readText().let(::JSONObject)

    private fun JSONArray.strings() = List(length()) { getString(it) }

    @Test fun directServerCollectionSelection() {
        assertEquals(1, contract.getInt("version"))
        val root = contract.getString("root")
        val namespaces = contract.getJSONObject("namespaces")
        val attributes = namespaces.keys().asSequence().joinToString(" ") { key ->
            "xmlns:$key=\"${namespaces.getString(key)}\""
        }
        val cases = contract.getJSONArray("cases")
        assertTrue(cases.length() > 0)
        val tested = mutableSetOf<String>()
        for (index in 0 until cases.length()) {
            val fixture = cases.getJSONObject(index)
            val home = fixture.getString("home")
            val rows = fixture.getJSONArray("responses").strings().joinToString("") { "<d:response>$it</d:response>" }
            val listing = "<d:multistatus $attributes>$rows</d:multistatus>"
            val expected = fixture.getJSONObject("expected")
            for (component in expected.keys()) {
                tested.add(component)
                val kind = DavKind.entries.single { it.component == component }
                val homeTag = if (kind == DavKind.Contact) "a:addressbook-home-set" else "c:calendar-home-set"
                val discovery = """<d:multistatus $attributes><d:response><d:href>$root</d:href>
                    <d:propstat><d:prop><$homeTag><d:href>$home</d:href></$homeTag></d:prop>
                    <d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response></d:multistatus>"""
                val depths = mutableListOf<Int>()
                val found = DavDiscovery.find(root, kind) { url, depth, _ ->
                    depths.add(depth)
                    when (depth) {
                        0 -> {
                            assertEquals(root, url.toString())
                            discovery
                        }
                        1 -> {
                            assertEquals(root.toHttpUrl().resolve(home), url)
                            listing
                        }
                        else -> error("Unexpected DAV depth")
                    }
                }
                assertEquals(listOf(0, 1), depths)
                val wanted = expected.getJSONArray(component)
                val actual = found.map { item ->
                    val url = item.url.toHttpUrl()
                    assertEquals(root.toHttpUrl().host, url.host)
                    assertTrue(url.isHttps)
                    listOf(url.encodedPath, item.title)
                }
                assertEquals("${fixture.getString("id")} · $component",
                    List(wanted.length()) { wanted.getJSONArray(it).strings() }, actual)
            }
        }
        assertEquals(setOf("VCARD", "VEVENT", "VTODO"), tested)
    }
}
