package org.schwier.leoposta

import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

internal class FolderPageUnavailable : IOException()

internal fun Snapshot<FolderHeaders>.page(limit: Int, oldest: Boolean) =
    Snapshot(value.page(limit, oldest), cached, copyGeneration)

internal fun Snapshot<FolderHeaders>.forFlags(order: FolderOrder): Snapshot<List<Letter>> =
    if (cached) page(order.requestSize, order.oldest) else Snapshot(value.fetched(), false, copyGeneration)

internal class FolderHeaders private constructor(
    private val total: Int?,
    private val last: Long?,
    private val recent: List<Letter>,
    private val earlier: List<Letter>
) {
    companion object {
        fun read(count: Int, limit: Int, oldest: Boolean, fetch: (IntRange) -> List<Letter>): FolderHeaders {
            fun checked(range: IntRange): List<Letter> {
                val rows = fetch(range)
                if (rows.size != range.last - range.first + 1) throw javax.mail.MessageRemovedException()
                return rows
            }
            val range = mailRange(count, limit, oldest)
            if (range.isEmpty()) return complete(emptyList())
            val rows = checked(range)
            if (range.last == count) return live(rows, oldest, count, rows.first().uid)
            val newest = mailRange(count, FolderOrder().requestSize, false)
            val recent = checked(maxOf(newest.first, range.last + 1)..count)
            if (recent.size == count - rows.size) return complete(recent + rows)
            return FolderHeaders(count, recent.first().uid, recent, rows)
        }

        fun live(rows: List<Letter>, oldest: Boolean, count: Int, last: Long?): FolderHeaders {
            require(count >= rows.size && (count == 0) == (last == null))
            require(count == 0 || rows.isNotEmpty())
            require(rows.all { (it.uid ushr 32) == (last?.ushr(32)) })
            return if (oldest && count > rows.size) FolderHeaders(count, last, emptyList(), rows)
            else {
                require(rows.firstOrNull()?.uid == last)
                FolderHeaders(count, last, rows, emptyList())
            }
        }

        fun complete(rows: List<Letter>) = live(rows, false, rows.size, rows.firstOrNull()?.uid)

        private fun legacy(rows: List<Letter>) = FolderHeaders(null, null, rows, emptyList())

        private fun letters(rows: JSONArray) = List(rows.length()) { i ->
            val row = rows.getJSONArray(i)
            Letter(row.getString(0).toLong(), row.getString(1), row.getString(2),
                row.getLong(3), row.getBoolean(4), row.getBoolean(5), row.getString(6),
                row.optString(7), row.optString(8), row.optString(9), row.optString(10))
        }

        fun decode(value: String): FolderHeaders {
            if (value.startsWith("[")) return legacy(letters(JSONArray(value)))
            val data = JSONObject(value)
            require(data.getInt("v") == 2)
            val count = data.getInt("count")
            val last = if (count == 0) null else data.getString("last").toLong()
            val recent = letters(data.getJSONArray("recent"))
            val earlier = letters(data.getJSONArray("earlier"))
            require(count >= recent.size + earlier.size)
            require(recent.isEmpty() || recent.first().uid == last)
            return FolderHeaders(count, last, recent, earlier)
        }
    }

    private fun encode(rows: List<Letter>): JSONArray {
        val data = JSONArray()
        for (e in rows) data.put(JSONArray().put(e.uid.toString()).put(e.from)
            .put(e.subject).put(e.date).put(e.read).put(e.starred).put(e.replyTo)
            .put(e.to).put(e.cc).put(e.messageId).put(e.references))
        return data
    }

    fun encode(): String {
        if (total == null) return encode(recent).toString()
        return JSONObject().put("v", 2).put("count", total).put("last", last?.toString())
            .put("recent", encode(recent)).put("earlier", encode(earlier)).toString()
    }

    fun latest(): List<Letter> = recent.take(1)

    fun fetched(): List<Letter> = if (earlier.isEmpty()) recent else recent + earlier

    fun page(limit: Int, oldest: Boolean): List<Letter> {
        val source = if (!oldest || recent.size == total) recent else earlier
        if (total == null && oldest || total != null && source.size < minOf(limit, total)) {
            throw FolderPageUnavailable()
        }
        return FolderOrder(oldest, limit).rows(source)
    }

    fun merged(previous: FolderHeaders, pinned: Boolean = false): FolderHeaders {
        if (total == null || total == recent.size) return this
        if (total != previous.total || last != previous.last) {
            if (!pinned || previous.recent.isEmpty()) return this
            if (recent.isNotEmpty()) {
                val kept = refreshSnapshot(previous.recent, recent, recent.size)
                return if (kept == recent) this else legacy(kept)
            }
            if (previous.recent.first().uid ushr 32 != last?.ushr(32)) return this
            val updates = earlier.associateBy { it.uid }
            return legacy(previous.recent.map { updates[it.uid] ?: it })
        }
        val fresh = (recent + earlier).associateBy { it.uid }
        fun extend(old: List<Letter>, fetched: List<Letter>): List<Letter> =
            if (old.size <= fetched.size) fetched else old.map { fresh[it.uid] ?: it }
        val head = extend(previous.recent, recent)
        val tail = extend(previous.earlier, earlier)
        val overlap = head.size - (total - tail.size)
        if (overlap < 0) return FolderHeaders(total, last, head, tail)
        if ((0 until overlap).any { head[head.size - overlap + it].uid != tail[it].uid }) return this
        return complete(head + tail.drop(overlap))
    }
}
