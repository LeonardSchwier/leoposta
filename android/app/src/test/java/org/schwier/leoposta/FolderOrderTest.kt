package org.schwier.leoposta

import java.io.File
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class FolderOrderTest {
    private val contract = generateSequence(File(".").absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/mailbox-order.json") }.first { it.isFile }.readText().let(::JSONObject)
    private val count = contract.getInt("count")
    private val step = contract.getInt("pageStep")
    private val messages = (count downTo 1).map { n ->
        Letter(Mail.identity(0xffffffffL, n.toLong()), "Sender", contract.getString("subject") + n,
            n.toLong(), n % 2 == 0, n % 2 != 0)
    }

    @Test fun firstAndLastWindowsStartAtOppositeEndsAndDoNotOverflow() {
        for (oldest in listOf(false, true)) {
            assertTrue(mailRange(0, step, oldest).isEmpty())
            assertEquals(1..(step - 1), mailRange(step - 1, step, oldest))
            assertEquals(1..step, mailRange(step, step, oldest))
            assertEquals(1..count, mailRange(count, Int.MAX_VALUE, oldest))
            assertThrows(IllegalArgumentException::class.java) { mailRange(-1, step, oldest) }
            assertThrows(IllegalArgumentException::class.java) { mailRange(count, 0, oldest) }
        }
        assertEquals(1..step, mailRange(count, step, true))
        assertEquals((count - step + 1)..count, mailRange(count, step, false))
        assertEquals(Int.MAX_VALUE..Int.MAX_VALUE, mailRange(Int.MAX_VALUE, 1, false))
    }

    @Test fun liveAndManuallySavedHeadersHaveIdenticalPagesWithTheLookaheadRemoved() {
        for (oldest in listOf(false, true)) {
            val order = FolderOrder(oldest)
            assertEquals(step, order.limit)
            val ids = mailRange(count, order.requestSize, oldest)
            val fetched = messages.filter { it.date.toInt() in ids }
            val shown = order.rows(fetched)
            assertEquals(step, shown.size)
            assertEquals(shown, order.rows(messages))
            assertTrue(order.hasMore(fetched))
            assertFalse(order.hasMore(shown))
            val ordered = orderedMail(shown, "", oldest)
            val start = contract.getInt(if (oldest) "oldest" else "newest")
            assertEquals(contract.getString("subject") + start, ordered.first().subject)
            assertEquals((if (oldest) messages.reversed() else messages).take(step), ordered)
            val expanded = order.more()
            assertEquals(step * 2, expanded.limit)
            assertEquals(messages, expanded.rows(messages))
            assertFalse(expanded.hasMore(messages))
            assertEquals(FolderOrder(!oldest), expanded.switched())
            assertEquals(step, order.limit)
        }
    }

    @Test fun requestSizeCannotOverflowOrAcceptEmptyWindows() {
        assertThrows(IllegalArgumentException::class.java) { FolderOrder(limit = 0) }
        val end = FolderOrder(limit = Int.MAX_VALUE - 20).more()
        assertEquals(Int.MAX_VALUE, end.requestSize)
        assertEquals(end, end.more())
        assertFalse(end.hasMore(emptyList()))
    }

    @Test fun orderingByDateDoesNotMoveTheExtraUidIntoTheDisplayedWindow() {
        val headers = messages.map { it.copy(date = -it.date) }
        assertEquals(headers.take(step).reversed(), orderedMail(FolderOrder().rows(headers), "", false))
        assertEquals(headers.takeLast(step), orderedMail(FolderOrder(true).rows(headers), "", true))
    }

    @Test fun retainedMailboxesKeepTheirGenerationAndDirectionSeparate() {
        val newest = listOf(messages.first().copy(uid = Mail.identity(1, count.toLong())))
        val old = messages.takeLast(step)
        val retained = FolderHeaders.complete(messages)
        assertEquals(old, retained.page(step, true))
        assertEquals(messages.take(step), retained.page(step, false))
        assertEquals(old, FolderOrder(true).rows(messages))
        assertEquals(newest, refreshSnapshot(old, newest, 1))
    }

    @Test fun oldestWindowObservesNewDeliveriesAndChangedMailboxGenerationsForRules() {
        val state = RuleState(cursor = RuleCursor(0xffffffffL, step.toLong()))
        val ranges = mutableListOf<IntRange>()
        val window = FolderHeaders.read(count, step + 1, true) { range ->
            ranges.add(range)
            messages.filter { it.date.toInt() in range }
        }
        assertEquals(listOf(1..(step + 1), (step + 2)..count), ranges)
        assertEquals(count.toLong(), state.afterDisabledRefresh(window.latest()).cursor?.last)
        val changed = FolderHeaders.complete(messages.map { it.copy(uid = Mail.identity(1, it.date)) })
        assertTrue(state.afterDisabledRefresh(changed.latest()).mailboxChanged)
        assertSame(state, state.afterDisabledRefresh(FolderHeaders.complete(emptyList()).latest()))
    }
}
