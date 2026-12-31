package org.schwier.leoposta

import java.text.Normalizer
import java.util.UUID
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

private fun listTitle(value: String) = Normalizer.normalize(value.trim(), Normalizer.Form.NFC).lowercase()

internal fun validTaskName(directory: DavDirectory, home: String, name: String): Boolean {
    if (home !in directory.homes || !home.endsWith('/') || name.length !in 1..200 || name.isBlank()) return false
    if (name.any {
            it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' ||
                it == '\ufffe' || it == '\uffff'
        }) return false
    if (name.codePoints().anyMatch { it in 0xd800..0xdfff }) return false
    val normalized = listTitle(name)
    return directory.calendars.none { row ->
        row.url.removeSuffix("/").substringBeforeLast('/') + "/" == home && listTitle(row.title) == normalized
    }
}

internal fun taskListRequest(
    login: DavLogin, directory: DavDirectory, home: String, name: String, id: UUID
): Request {
    require(validTaskName(directory, home, name))
    val target = DavDiscovery.checkedLocation(login, home).newBuilder()
        .addPathSegment(id.toString()).addPathSegment("").build()
    require(target.toString().length <= 4096 && directory.calendars.none { it.url == target.toString() })
    val label = name.trim().replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
    val body = """<?xml version="1.0" encoding="utf-8"?>
<c:mkcalendar xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:set><d:prop>
<d:displayname>$label</d:displayname>
<c:supported-calendar-component-set><c:comp name="VTODO"/></c:supported-calendar-component-set>
</d:prop></d:set></c:mkcalendar>"""
    val request = Request.Builder().url(target).header("If-None-Match", "*")
        .method("MKCALENDAR", body.toRequestBody("application/xml; charset=utf-8".toMediaType())).build()
    return with(Dav) { request.singleWrite() }
}
