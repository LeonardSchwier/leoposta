package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class FolderHeadersTest {
    private val rows = (125L downTo 1).map { id ->
        Letter(Mail.identity(0xffffffffL, id), "Sender", "Subject $id", id, true, false,
            "Reply", "To", "Cc", "<$id@example.test>", "References")
    }

    private fun page(oldest: Boolean, all: List<Letter> = rows, size: Int = 101) =
        FolderHeaders.live(FolderOrder(oldest, size).rows(all), oldest, all.size, all.firstOrNull()?.uid)

    private fun saved(cache: FolderHeaders) = FolderHeaders.decode(cache.encode())

    @Test fun deliveryInOldestFirstKeepsTheNextStartupAndTheRuleCursorCurrent() {
        val delivery = rows.first().copy(uid = Mail.identity(0xffffffffL, 126), date = 126)
        val current = listOf(delivery) + rows
        val requests = mutableListOf<IntRange>()
        val window = FolderHeaders.read(current.size, 101, true) { range ->
            requests.add(range)
            current.filter { it.date.toInt() in range }
        }
        assertEquals(listOf(1..101, 102..126), requests)
        val restored = saved(window.merged(FolderHeaders.complete(rows)))
        assertEquals(current.take(101), restored.page(101, false))
        assertEquals(current.takeLast(101), restored.page(101, true))
        val rules = RuleState(cursor = RuleCursor(0xffffffffL, 125))
        assertEquals(126L, rules.afterDisabledRefresh(window.latest()).cursor?.last)
    }

    @Test fun distantWindowsReadExactlyTheDisplayedAndRecentRanges() {
        val all = (1200L downTo 1).map { id -> rows.first().copy(uid = Mail.identity(12, id), date = id) }
        val requests = mutableListOf<IntRange>()
        fun read(oldest: Boolean) = FolderHeaders.read(all.size, 201, oldest) { range ->
            requests.add(range)
            all.filter { it.date.toInt() in range }
        }
        val oldest = saved(read(true))
        assertEquals(listOf(1..201, 1100..1200), requests)
        assertEquals(all.takeLast(201), oldest.page(201, true))
        assertEquals(all.take(101), oldest.page(101, false))
        val requested = FolderOrder(true, 200)
        val seen = Snapshot(oldest, false, "copy").forFlags(requested)
        assertEquals(all.take(101) + all.takeLast(201), seen.value)
        assertEquals(all.takeLast(200), requested.rows(seen.value))
        assertEquals("copy", seen.copyGeneration)
        val offline = Snapshot(oldest, true).forFlags(requested)
        assertEquals(all.takeLast(201), offline.value)
        assertThrows(FolderPageUnavailable::class.java) { Snapshot(oldest, true).forFlags(requested.more()) }
        assertThrows(FolderPageUnavailable::class.java) { oldest.page(202, true) }
        requests.clear()
        assertEquals(all.take(201), read(false).page(201, false))
        assertEquals(listOf(1000..1200), requests)
        assertThrows(javax.mail.MessageRemovedException::class.java) {
            FolderHeaders.read(rows.size, 101, false) { rows.take(100) }
        }
        assertTrue(FolderHeaders.read(0, 101, true) { error("Unexpected fetch") }.latest().isEmpty())
    }

    @Test fun missingPagesDoNotConsumeTheLookaheadOrChangeOrder() {
        for (oldest in listOf(false, true)) {
            val partial = saved(page(oldest))
            assertEquals(FolderOrder(oldest, 101).rows(rows), partial.page(101, oldest))
            assertThrows(FolderPageUnavailable::class.java) { partial.page(201, oldest) }
            assertThrows(FolderPageUnavailable::class.java) { partial.page(101, !oldest) }
            assertEquals(100, FolderOrder(oldest).rows(partial.page(101, oldest)).size)
        }
    }

    @Test fun overlappingWindowsFormOneCopyAndRefreshBothStarAndReadStatus() {
        val edited = rows.map { if (it.date == 60L) it.copy(starred = true, read = false) else it }
        for (oldest in listOf(false, true)) {
            val both = saved(page(!oldest, edited).merged(saved(page(oldest))))
            assertEquals(edited, both.page(201, false))
            assertEquals(edited, both.page(201, true))
            val restored = saved(page(oldest).merged(both))
            assertEquals(rows, restored.page(201, !oldest))
            assertEquals(rows.takeLast(101), restored.page(101, true))
        }
    }

    @Test fun distantWindowsDoNotInventTheUnseenMiddle() {
        val both = saved(page(true, size = 40).merged(page(false, size = 40)))
        assertEquals(rows.take(40), both.page(40, false))
        assertEquals(rows.takeLast(40), both.page(40, true))
        assertThrows(FolderPageUnavailable::class.java) { both.page(41, false) }
        assertThrows(FolderPageUnavailable::class.java) { both.page(125, true) }
    }

    @Test fun changesInSizeHighestUidOrValidityRetireUnrelatedRanges() {
        val replacements = listOf(rows.dropLast(1),
            listOf(rows.first().copy(uid = Mail.identity(0xffffffffL, 126))) + rows.dropLast(1),
            rows.map { it.copy(uid = Mail.identity(1, it.date)) })
        for (replacement in replacements) {
            val refreshed = saved(page(true, replacement).merged(page(false)))
            assertEquals(replacement.takeLast(101), refreshed.page(101, true))
            assertThrows(FolderPageUnavailable::class.java) { refreshed.page(101, false) }
        }
    }

    @Test fun aCompletePageIsAvailableAtEitherEndIncludingAnEmptyInbox() {
        for (size in listOf(0, 1, 100, 101)) {
            val all = rows.take(size)
            for (oldest in listOf(true, false)) {
                val window = saved(page(oldest, all).merged(page(!oldest)))
                assertEquals(all, window.page(201, true))
                assertEquals(all, window.page(201, false))
            }
        }
    }

    @Test fun oldNewestFirstSnapshotsRemainReadableWithoutInventingASecondEnd() {
        val legacy = FolderHeaders.decode("""[["4294967303","Sender","Subject",7,true,false,"Reply"]]""")
        val expected = listOf(Letter(Mail.identity(1, 7), "Sender", "Subject", 7, true, false, "Reply"))
        assertEquals(expected, legacy.page(101, false))
        assertThrows(FolderPageUnavailable::class.java) { legacy.page(101, true) }
        assertEquals(rows.take(101), saved(page(false).merged(legacy, true)).page(101, false))
        assertThrows(IllegalArgumentException::class.java) { FolderHeaders.decode("""{"v":99}""") }
    }

    @Test fun anOlderPageCannotOverwriteAPinnedNewestFirstCopy() {
        val prior = page(false, rows.dropLast(1))
        val next = saved(page(true).merged(prior, true))
        assertEquals(rows.take(101), next.page(101, false))
        assertThrows(FolderPageUnavailable::class.java) { next.page(101, true) }
    }
}
