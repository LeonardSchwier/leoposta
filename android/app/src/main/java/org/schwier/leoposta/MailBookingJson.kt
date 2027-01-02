package org.schwier.leoposta

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener

internal class MailBookingJson(private val input: String) {
    private var at = 0
    private var remaining = 4000

    fun read(): Any? {
        if (input.length > 100_000) return null
        return try {
            space()
            if (input.getOrNull(at) != '{' && input.getOrNull(at) != '[') return null
            val root = value(0)
            space()
            root.takeIf { at == input.length }
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: JSONException) {
            null
        }
    }

    private fun space() {
        while (at < input.length && input[at] in " \r\n\t") at++
    }

    private fun eat(c: Char): Boolean {
        space()
        if (input.getOrNull(at) != c) return false
        at++
        return true
    }

    private fun string(): String {
        val begin = at
        require(at < input.length && input[at++] == '"')
        while (at < input.length) {
            val c = input[at++]
            require(c >= ' ')
            if (c == '"') return JSONTokener(input.substring(begin, at)).nextValue() as String
            if (c == '\\') {
                require(at < input.length && input[at] in "\"\\/bfnrtu")
                if (input[at++] == 'u') repeat(4) {
                    require(at < input.length && input[at++] in "0123456789abcdefABCDEF")
                }
            }
        }
        throw IllegalArgumentException()
    }

    private fun value(depth: Int): Any {
        require(depth <= 12 && --remaining >= 0)
        space()
        if (eat('{')) {
            val obj = JSONObject()
            if (!eat('}')) {
                do {
                    space()
                    val key = string()
                    require(key.length <= 500 && !obj.has(key) && eat(':'))
                    obj.put(key, value(depth + 1))
                } while (eat(','))
                require(eat('}'))
            }
            return obj
        }
        if (eat('[')) {
            val array = JSONArray()
            if (!eat(']')) {
                do {
                    array.put(value(depth + 1))
                } while (eat(','))
                require(eat(']'))
            }
            return array
        }
        if (input.getOrNull(at) == '"') return string()
        val begin = at
        while (at < input.length && input[at] !in ",]} \r\n\t") at++
        require(at - begin in 1..40)
        return when (val atom = input.substring(begin, at)) {
            "true" -> true
            "false" -> false
            "null" -> JSONObject.NULL
            else -> {
                require(numeric.matches(atom))
                atom.toLongOrNull() ?: atom.toDouble().also { require(it.isFinite()) }
            }
        }
    }

    private companion object {
        val numeric = Regex("""-?(?:0|[1-9][0-9]{0,39})(?:\.[0-9]{1,39})?(?:[eE][+-]?[0-9]{1,39})?""")
    }
}
