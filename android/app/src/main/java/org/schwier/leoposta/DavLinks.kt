package org.schwier.leoposta

import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import java.net.URI

private val httpsLink = Regex("""https://[^\s<>\\"]{1,2048}""", RegexOption.IGNORE_CASE)

private fun conference(value: String): HttpUrl? {
    val uri = runCatching { URI.create(value) }.getOrNull() ?: return null
    if (uri.rawUserInfo != null || uri.host == null || uri.port !in listOf(-1, 443)) return null
    val link = value.toHttpUrlOrNull() ?: return null
    val site = link.host
    val path = link.encodedPath
    val matches = when {
        site == "meet.google.com" -> path.matches(Regex("/[a-z]{3}-[a-z]{4}-[a-z]{3}/?"))
        site == "teams.microsoft.com" || site == "teams.live.com" ->
            path.startsWith("/l/meetup-join/") || path.startsWith("/meet/")
        site == "zoom.us" || site.endsWith(".zoom.us") -> path.startsWith("/j/") || path.startsWith("/my/")
        site == "webex.com" || site.endsWith(".webex.com") -> path.contains("/meet/") || path.endsWith("/j.php")
        site == "meet.jit.si" -> path.length > 1
        else -> path.matches(Regex("""/(?:[^/]+/)*(?:index\.php/)?call/[A-Za-z0-9_-]{5,128}/?"""))
    }
    return link.takeIf { matches && it.isHttps }
}

internal fun DavDocument.meetingLinks(): List<HttpUrl> {
    if (kind != DavKind.Event || field("STATUS").equals("CANCELLED", true)) return emptyList()
    val keys = listOf("CONFERENCE", "X-MICROSOFT-SKYPETEAMSMEETINGURL", "URL", "LOCATION", "DESCRIPTION")
    return keys.asSequence().flatMap { values(it).asSequence() }
        .flatMap { httpsLink.findAll(it.take(16384)) }
        .mapNotNull { conference(it.value.trimEnd('.', ',', ';', ')', ']')) }.distinct().take(6).toList()
}
