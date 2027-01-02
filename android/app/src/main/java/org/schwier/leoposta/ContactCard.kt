package org.schwier.leoposta

import java.util.Base64

private const val PHOTO_LIMIT = 40_000
private const val CARD_LIMIT = 64 * 1024
private val pngSignature = byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10)
private val jpegSignature = byteArrayOf(-1, -40, -1)

internal class ContactPhoto private constructor(val mime: String, private val content: ByteArray) {
    fun bytes() = content.copyOf()
    fun dataUri() = "data:$mime;base64," + Base64.getEncoder().encodeToString(content)

    companion object {
        fun maxBytes(mime: String) = (PHOTO_LIMIT - "data:$mime;base64,".length) / 4 * 3

        fun from(mime: String, bytes: ByteArray): ContactPhoto {
            val signature = when (mime) {
                "image/jpeg" -> jpegSignature
                "image/png" -> pngSignature
                else -> throw IllegalArgumentException()
            }
            require(bytes.size in signature.size..maxBytes(mime))
            val snapshot = bytes.copyOf()
            require(signature.indices.all { snapshot[it] == signature[it] })
            return ContactPhoto(mime, snapshot)
        }
    }
}

internal sealed interface ContactPhotoEdit {
    object Keep : ContactPhotoEdit
    object Remove : ContactPhotoEdit
    class Replace(val photo: ContactPhoto) : ContactPhotoEdit
}

private fun inlinePhoto(line: String): ContactPhoto? {
    if (line.length > PHOTO_LIMIT + 1024) return null
    val colon = contactSeparator(line)
    if (colon !in 1..1024) return null
    val head = line.take(colon)
    val parameters = head.uppercase().split(';').drop(1)
    val raw = line.substring(colon + 1)
    val mime: String
    val encoded: String
    if (raw.startsWith("data:", ignoreCase = true)) {
        val uri = raw.replace("\\;", ";").replace("\\,", ",")
        mime = when (uri.substringBefore(',').lowercase()) {
            "data:image/jpeg;base64" -> "image/jpeg"
            "data:image/png;base64" -> "image/png"
            else -> return null
        }
        encoded = uri.substringAfter(',', "")
    } else {
        val encoding = parameters.singleOrNull { it.startsWith("ENCODING=") }
        if (encoding !in listOf("ENCODING=B", "ENCODING=BASE64")) return null
        mime = when (parameters.singleOrNull { it.startsWith("TYPE=") }?.substringAfter('=')?.removePrefix("IMAGE/")) {
            "JPEG", "JPG" -> "image/jpeg"
            "PNG" -> "image/png"
            else -> return null
        }
        encoded = raw
    }
    if (encoded.length > PHOTO_LIMIT || encoded.length % 4 != 0) return null
    return try {
        val bytes = Base64.getDecoder().decode(encoded)
        if (Base64.getEncoder().encodeToString(bytes) != encoded) return null
        ContactPhoto.from(mime, bytes)
    } catch (_: IllegalArgumentException) {
        null
    }
}

internal fun DavDocument.contactPhoto(): ContactPhoto? {
    if (kind != DavKind.Contact) return null
    return properties("PHOTO").firstNotNullOfOrNull(::inlinePhoto)
}

internal fun ContactPhoto.property(v4: Boolean): String {
    val uri = dataUri()
    if (v4) return "PHOTO:$uri"
    return "PHOTO;ENCODING=b;TYPE=" + mime.substringAfter('/').uppercase() + ":" + uri.substringAfter(',')
}

internal fun renderContact(base: DavDocument?, fields: Map<String, String>, photo: ContactPhotoEdit): String {
    require(base == null || base.kind == DavKind.Contact)
    val result = (base ?: emptyDav(DavKind.Contact)).render(fields, photo)
    if (photo is ContactPhotoEdit.Replace) require(result.toByteArray().size <= CARD_LIMIT)
    return result
}

private val inlineImageHeader = Regex("""(data:image/[a-z0-9.+-]{1,100})\\?;(base64)\\?,""", RegexOption.IGNORE_CASE)

internal fun normalizedPhoto(line: String): String {
    val start = contactSeparator(line) + 1
    if (start == 0) return line
    val header = inlineImageHeader.matchAt(line, start) ?: return line
    val escaped = header.groupValues[1] + "\\;" + header.groupValues[2] + "\\,"
    return if (header.value == escaped) line else line.replaceRange(header.range, escaped)
}

internal fun contactForUpload(raw: String): String {
    val lines = unfoldDav(raw)
    if (lines.none { key(it) == "PHOTO" }) return raw
    var depth = 0
    var changed = false
    val output = lines.map { line ->
        if (line.startsWith("BEGIN:", true)) depth++
        if (line.startsWith("END:", true)) depth--
        if (depth != 1 || key(line) != "PHOTO") return@map line
        normalizedPhoto(line).also { if (it != line) changed = true }
    }
    return if (changed) fileWire(output) else raw
}

internal fun DavDocument.keepsContactPhotos(expected: DavDocument): Boolean {
    require(kind == DavKind.Contact && expected.kind == DavKind.Contact)
    fun DavDocument.photos() = properties("PHOTO").groupingBy(::normalizedPhoto).eachCount()
    val available = photos()
    return expected.photos().all { (line, count) ->
        val colon = contactSeparator(line)
        colon > 0 && line.substring(colon + 1).isNotBlank() && available.getOrDefault(line, 0) >= count
    }
}

internal fun checkedContactUpload(raw: String): String =
    contactForUpload(raw).also { require(it.toByteArray().size <= CARD_LIMIT) }

internal fun uploadContact(base: DavDocument?, fields: Map<String, String>, photo: ContactPhotoEdit): String {
    val body = renderContact(base, fields, photo)
    return if (photo is ContactPhotoEdit.Replace) checkedContactUpload(body) else contactForUpload(body)
}
