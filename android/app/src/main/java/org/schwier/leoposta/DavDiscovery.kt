package org.schwier.leoposta

import okhttp3.HttpUrl
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.net.URI

internal data class DavCollection(val url: String, val title: String) {
    override fun toString() = "DavCollection(redacted)"
}

internal class DavDirectory @JvmOverloads constructor(
    val collections: List<DavCollection>, val homes: List<String>, val calendars: List<DavCollection>,
    val incomplete: Boolean = false
) {
    override fun toString() = "DavDirectory(redacted)"
}

internal object DavDiscovery {
    private const val DAV = "DAV:"
    private const val CARD = "urn:ietf:params:xml:ns:carddav"
    private const val CAL = "urn:ietf:params:xml:ns:caldav"
    private const val LIMIT = 2 * 1024 * 1024
    private val unsafe = Regex("%(2f|5c|25|2e|00|0d|0a)", RegexOption.IGNORE_CASE)
    private val success = Regex("""HTTP/\d+(?:\.\d+)?\s+200(?:\s+.*)?""", RegexOption.IGNORE_CASE)
    private val lookup = """<d:propfind xmlns:d="DAV:" xmlns:a="$CARD" xmlns:c="$CAL">
        <d:prop><d:current-user-principal/><a:addressbook-home-set/><c:calendar-home-set/>
        <d:resourcetype/><d:displayname/><c:supported-calendar-component-set/></d:prop></d:propfind>"""
    private val listing = """<d:propfind xmlns:d="DAV:" xmlns:c="$CAL">
        <d:prop><d:resourcetype/><d:displayname/><c:supported-calendar-component-set/></d:prop></d:propfind>"""

    internal class Element(val ns: String, val name: String, val component: String?) {
        val children = mutableListOf<Element>()
        val text = StringBuilder()
        fun matches(namespace: String, property: String) = ns == namespace && name == property
        fun value() = text.toString().trim()
        fun named(namespace: String, property: String) = children.filter { it.matches(namespace, property) }
        fun one(namespace: String, property: String): Element? {
            val matches = named(namespace, property)
            require(matches.size <= 1)
            return matches.firstOrNull()
        }

        fun successfulProperties(): List<Element> {
            one(DAV, "status")?.let { require(success.matches(it.value())) }
            return named(DAV, "propstat").filter {
                success.matches(it.one(DAV, "status")?.value().orEmpty())
            }.flatMap { requireNotNull(it.one(DAV, "prop")).children }
        }
    }

    internal fun responses(xml: String, documents: Boolean = false) = parse(xml, documents, 2000, 30000)

    internal fun report(xml: String) = parse(xml, true, 5000, 50000)

    private fun parse(xml: String, documents: Boolean, maxResponses: Int, maxNodes: Int): List<Element> {
        require(xml.length <= LIMIT && !xml.contains("<!DOCTYPE", ignoreCase = true))
        val parser = XmlPullParserFactory.newInstance().apply { isNamespaceAware = true }.newPullParser()
        require(!parser.getFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL))
        parser.setInput(xml.reader())
        val top = Element("", "", null)
        val stack = mutableListOf(top)
        var tokens = 0
        var nodes = 0
        while (parser.nextToken() != XmlPullParser.END_DOCUMENT) {
            require(++tokens <= 100000 && parser.depth <= 16)
            when (parser.eventType) {
                XmlPullParser.DOCDECL -> throw IllegalArgumentException()
                XmlPullParser.START_TAG -> {
                    require(++nodes <= maxNodes && parser.attributeCount <= 40)
                    val element = Element(parser.namespace, parser.name, parser.getAttributeValue(null, "name"))
                    stack.last().children.add(element)
                    stack.add(element)
                }
                XmlPullParser.END_TAG -> stack.removeAt(stack.lastIndex)
                XmlPullParser.TEXT, XmlPullParser.CDSECT, XmlPullParser.ENTITY_REF -> {
                    val text = requireNotNull(parser.text)
                    val node = stack.last()
                    val data = documents && (node.matches(CARD, "address-data") || node.matches(CAL, "calendar-data"))
                    if (data || text.isNotBlank() || node.name in setOf("href", "displayname", "status")) {
                        val buffer = node.text
                        require(buffer.length + text.length <= if (data) LIMIT else 8192)
                        buffer.append(text)
                    }
                }
            }
        }
        val root = top.children.singleOrNull()
        require(root != null && root.matches(DAV, "multistatus") && stack.size == 1)
        val entries = root.named(DAV, "response")
        if (documents) {
            val description = root.one(DAV, "responsedescription")
            if (description != null) require(description === root.children.last() && description.children.isEmpty())
            require(root.children.size == entries.size + if (description != null) 1 else 0)
        }
        return entries.also { require(it.size <= maxResponses) }
    }

    private fun asDirectory(url: HttpUrl) =
        if (url.encodedPath.endsWith('/')) url else url.newBuilder().addPathSegment("").build()

    fun forCollection(login: DavLogin): DavLogin {
        val directory = asDirectory(Dav.endpoint(login.url)).toString()
        require(directory.length <= 4096)
        return login.copy(url = directory)
    }

    private fun resolve(base: HttpUrl, href: String): HttpUrl {
        require(href.isNotBlank() && href.length <= 4096 && !href.startsWith("//"))
        val uri = URI.create(href)
        require(uri.rawAuthority == null || uri.isAbsolute)
        require(uri.rawUserInfo == null && uri.rawQuery == null && uri.rawFragment == null)
        require(uri.rawPath != null && uri.rawPath.split('/').none { it == "." || it == ".." })
        require(!unsafe.containsMatchIn(uri.rawPath))
        val target = Dav.endpoint(asDirectory(base).toUri().resolve(uri).toASCIIString())
        require(target.host == base.host && target.port == base.port && target.scheme == base.scheme)
        require(target.pathSegments.none { part -> part.any(Char::isISOControl) })
        return asDirectory(target)
    }

    fun checkedLocation(login: DavLogin, address: String): HttpUrl =
        resolve(Dav.endpoint(login.url), address).also { require(it.toString() == address) }

    private class Found(val url: HttpUrl, val properties: List<Element>) {
        fun links(namespace: String, name: String) = properties.filter { it.matches(namespace, name) }
            .flatMap { it.named(DAV, "href") }.map { resolve(url, it.value()) }.distinct()

        fun isCollection() = properties.any { property ->
            property.matches(DAV, "resourcetype") && property.children.any { it.matches(DAV, "collection") }
        }

        fun calendar() = properties.any { property ->
            property.matches(DAV, "resourcetype") && property.children.any { it.matches(CAL, "calendar") }
        }

        fun collection(kind: DavKind): DavCollection? {
            val type = properties.filter { it.matches(DAV, "resourcetype") }.flatMap { it.children }
            if (kind == DavKind.Contact) {
                if (type.none { it.matches(CARD, "addressbook") }) return null
            } else {
                if (!calendar()) return null
                val sets = properties.filter { it.matches(CAL, "supported-calendar-component-set") }
                if (sets.isEmpty()) {
                    if (kind == DavKind.Task) return null
                } else if (sets.none { set ->
                    set.named(CAL, "comp").any { it.component.equals(kind.component, true) }
                }) return null
            }
            return description()
        }

        fun description(): DavCollection {
            val name = properties.firstOrNull { it.matches(DAV, "displayname") }?.value().orEmpty()
                .filterNot { it.isISOControl() || it in '\u202a'..'\u202e' || it in '\u2066'..'\u2069' }
                .trim().take(256)
            val title = name.ifBlank { url.pathSegments.lastOrNull { it.isNotBlank() } ?: url.host }
            return DavCollection(url.toString(), title)
        }
    }

    private fun records(url: HttpUrl, body: String): List<Found> =
        responses(body).mapNotNull { response ->
            val href = response.one(DAV, "href")?.value() ?: return@mapNotNull null
            val target = runCatching { resolve(url, href) }.getOrNull() ?: return@mapNotNull null
            val status = response.one(DAV, "status")
            if (status != null && !success.matches(status.value())) return@mapNotNull Found(target, emptyList())
            val properties = response.named(DAV, "propstat").filter {
                success.matches(it.one(DAV, "status")?.value().orEmpty())
            }.flatMap { it.one(DAV, "prop")?.children.orEmpty() }
            Found(target, properties)
        }

    fun find(root: String, kind: DavKind, propfind: (url: HttpUrl, depth: Int, body: String) -> String) =
        directory(root, kind, false, propfind).collections

    fun directory(
        root: String,
        kind: DavKind,
        siblings: Boolean,
        propfind: (url: HttpUrl, depth: Int, body: String) -> String
    ): DavDirectory {
        val base = Dav.endpoint(root)
        val card = kind == DavKind.Contact
        val namespace = if (card) CARD else CAL
        val homeTag = if (card) "addressbook-home-set" else "calendar-home-set"
        fun inspect(url: HttpUrl): Found? {
            val response = records(url, propfind(url, 0, lookup))
            return response.singleOrNull { it.url == asDirectory(url) }
        }

        val start = inspect(base) ?: return DavDirectory(emptyList(), emptyList(), emptyList())
        val collections = linkedMapOf<String, DavCollection>()
        val calendars = linkedMapOf<String, DavCollection>()
        val active = start.collection(kind)
        if (active != null) {
            collections[active.url] = active
            if (!card) calendars[active.url] = active
            if (!siblings) return DavDirectory(listOf(active), emptyList(), calendars.values.toList())
        }

        val direct = start.links(namespace, homeTag)
        val homes = if (direct.isNotEmpty()) direct else {
            val principals = start.links(DAV, "current-user-principal")
            require(principals.size <= 1)
            val principal = principals.singleOrNull()
            if (principal == null || principal == start.url) emptyList()
            else inspect(principal)?.links(namespace, homeTag).orEmpty()
        }
        require(homes.size <= 5)
        val available = mutableListOf<String>()
        var listed = false
        for (home in homes) {
            val body = try {
                propfind(home, 1, listing)
            } catch (_: DavListingDenied) {
                continue
            }
            val members = records(home, body)
            listed = true
            val self = members.filter { it.url == home }
            if (self.isEmpty() || self.singleOrNull()?.isCollection() == true) available.add(home.toString())
            for (record in members) {
                val path = record.url.pathSegments
                if (path.size != home.pathSegments.size + 1 || path.dropLast(2) != home.pathSegments.dropLast(1)) continue
                if (path[path.lastIndex - 1].isBlank()) continue
                if (!card && record.calendar()) {
                    val calendar = record.description()
                    calendars.putIfAbsent(calendar.url, calendar)
                    require(calendars.size <= 2000)
                }
                val collection = record.collection(kind) ?: continue
                collections.putIfAbsent(collection.url, collection)
                require(collections.size <= 2000)
            }
        }
        if (homes.isNotEmpty() && !listed) throw DavListingDenied()
        return DavDirectory(collections.values.toList(), available, calendars.values.toList(), available.size < homes.size)
    }
}
