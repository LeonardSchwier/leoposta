package org.schwier.leoposta

private const val PAGE_SIZE = 100

internal fun mailRange(count: Int, limit: Int, oldest: Boolean): IntRange {
    require(count >= 0 && limit > 0)
    val size = minOf(count, limit)
    return if (oldest) 1..size else (count - size + 1)..count
}

internal data class FolderOrder(val oldest: Boolean = false, val limit: Int = PAGE_SIZE) {
    init { require(limit > 0) }

    val requestSize get() = if (limit == Int.MAX_VALUE) limit else limit + 1

    fun switched() = FolderOrder(!oldest)

    fun more() = copy(limit = minOf(Int.MAX_VALUE - PAGE_SIZE, limit) + PAGE_SIZE)

    fun hasMore(letters: List<Letter>) = letters.size > limit

    fun rows(letters: List<Letter>) = if (oldest) letters.takeLast(limit) else letters.take(limit)
}
