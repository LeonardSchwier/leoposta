package org.schwier.leoposta

import java.util.Locale
import javax.mail.internet.ContentType

internal fun distinctParameters(header: String): Set<String> {
    require(header.length <= 8192)
    val raw = header.replace(Regex("""\r?\n[ \t]+"""), " ")
    require(raw.none { it.isISOControl() && it != '\t' })
    val fields = mutableSetOf<String>()
    var quoted = false
    var escaped = false
    var parameter = -1
    for (i in 0..raw.length) {
        val ch = raw.getOrNull(i)
        when {
            escaped -> escaped = false
            quoted && ch == '\\' -> escaped = true
            ch == '"' -> quoted = !quoted
            !quoted && (ch == ';' || ch == null) -> {
                if (parameter >= 0) {
                    val pair = raw.substring(parameter, i).trim()
                    val key = pair.substringBefore('=').trim().uppercase(Locale.ROOT)
                    require(key.isNotBlank() && key.all { it in 'A'..'Z' || it in '0'..'9' || it == '-' })
                    require(pair.substringAfter('=', "").isNotBlank() && fields.add(key))
                }
                parameter = i + 1
            }
        }
    }
    require(!quoted && !escaped)
    return fields
}

internal fun inviteMethod(header: String, data: ByteArray): String? {
    val fields = distinctParameters(header)
    val type = ContentType(header)
    val charset = type.getParameter("charset")
    if (charset != null) {
        require("CHARSET" in fields)
        if (charset.equals("US-ASCII", true)) require(data.none { it < 0 })
        else require(charset.equals("UTF-8", true))
    } else require("CHARSET" !in fields)
    val method = type.getParameter("method")
    require((method != null) == ("METHOD" in fields))
    return method
}
