package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class KeyboardListTest {
    private val first = Letter(12, "Erika", "Mailbox", 2, false, false)
    private val second = first.copy(uid = 11, date = 1, subject = "Notes")
    private val third = first.copy(uid = 10, date = 1, from = "Mia")
    private val sorted = listOf(first, second, third)

    @Test fun changingSearchOrSortBeforeRecompositionCannotOpenAStaleUid() {
        val filtered = MailFrame(sorted, "notes", "", false)
        assertEquals(listOf(second), filtered.rows)
        assertTrue(filtered.current(sorted, "notes", "", false))
        assertFalse(filtered.current(sorted, "", "", false))
        assertFalse(filtered.current(sorted, "notes", "other", false))
        assertFalse(filtered.current(sorted.toMutableList(), "notes", "", false))
        assertFalse(filtered.current(sorted, "notes", "", true))
        assertEquals(first, mailNeighbour(filtered.visible(sorted, "", "", false), null, 1))
        assertEquals(second, mailNeighbour(filtered.visible(sorted, "", "", true), null, 1))
        assertNull(mailNeighbour(filtered.visible(emptyList(), "", "", false), null, 1))
    }

    @Test fun cancelledServerScanStopsBeforeAnotherWindowOrTheEnvelopeRequest() {
        for (size in listOf(401, 501, 1650)) {
            val job = kotlinx.coroutines.Job()
            var calls = 0
            assertThrows(kotlinx.coroutines.CancellationException::class.java) {
                latestFolderMatches(size, { if (!job.isActive) throw kotlinx.coroutines.CancellationException() }) { first, _ ->
                    calls++
                    job.cancel()
                    listOf(first)
                }
            }
            assertEquals(1, calls)
        }
    }

    @Test fun privateInputOwnsEveryKeyUntilItsOwnFocusEnds() {
        val owner = MailInputFocus()
        val first = Any()
        val next = Any()
        assertFalse(owner.typingSecret)
        owner.focus(first, true)
        assertTrue(owner.typingSecret)
        owner.focus(next, true)
        owner.focus(first, false)
        assertTrue(owner.typingSecret)
        owner.focus(next, false)
        assertFalse(owner.typingSecret)
    }

    @Test fun latestProviderMatchesSkipEmptyRangesAndNeverFallBackAfterRejection() {
        val requests = mutableListOf<IntRange>()
        val matches = latestFolderMatches(1_200) { first, last ->
            requests += first..last
            (first..last).filter { it % 2 == 0 }
        }
        assertEquals(listOf(701..1200, 201..700), requests)
        assertEquals((202..1200 step 2).toList(), matches)
        assertEquals(listOf(1), latestFolderMatches(1_001) { first, _ -> if (first == 1) listOf(1) else emptyList() })
        assertTrue(latestFolderMatches<Int>(0) { _, _ -> error("Empty folder") }.isEmpty())
        assertThrows(javax.mail.MessagingException::class.java) {
            latestFolderMatches(600) { first, _ ->
                if (first == 1) throw javax.mail.MessagingException("Refused")
                listOf(501)
            }
        }
    }

    @Test fun listAndReaderShareFilteredOrderAndWrapOnlyDisplayedRows() {
        val letters = listOf(third, second, first)
        assertEquals(sorted, orderedMail(letters, "", false))
        assertEquals(listOf(third, first), orderedMail(letters, "BOX", true))
        val visible = orderedMail(letters, "erika", false)
        assertEquals(listOf(first, second), visible)
        assertNull(mailNeighbour(emptyList(), null, 1))
        assertEquals(first, mailNeighbour(visible, null, 1))
        assertEquals(second, mailNeighbour(visible, null, -1))
        assertEquals(first, mailNeighbour(visible, second.uid, 1))
        assertEquals(second, mailNeighbour(visible, first.uid, -1))
        assertNull(mailNeighbour(visible, third.uid, 1))
    }

    @Test fun arrowSelectionCanExpandShrinkAndStopAtBothEdges() {
        val start = extendSelection(sorted, null, second.uid, 1)!!
        assertEquals(setOf(11L, 10L), start.ids)
        assertEquals(10L, start.cursor)
        assertEquals(start, extendSelection(sorted, start, null, 1))
        val middle = extendSelection(sorted, start, null, -1)!!
        assertEquals(setOf(11L), middle.ids)
        val top = extendSelection(sorted, middle, null, -1)!!
        assertEquals(setOf(12L, 11L), top.ids)
        assertEquals(12L, top.cursor)
        assertEquals(top, extendSelection(sorted, top, null, -1))
        assertEquals(setOf(12L), extendSelection(sorted, null, null, 1)?.ids)
        assertEquals(setOf(10L), extendSelection(sorted, null, null, -1)?.ids)
    }

    @Test fun selectionNeverSubstitutesAnotherMailAfterTheFolderChanged() {
        val selected = extendSelection(sorted, null, second.uid, 1)!!
        assertNull(extendSelection(emptyList(), null, null, -1))
        assertNull(extendSelection(sorted.drop(1), null, first.uid, 1))
        assertNull(extendSelection(sorted.dropLast(1), selected, null, -1))
        assertNull(extendSelection(sorted.map { it.copy(uid = it.uid + (1L shl 32)) }, selected, null, -1))
        val inserted = sorted.dropLast(1) + first.copy(uid = 9) + third
        assertNull(extendSelection(inserted, selected, null, -1))
    }

    @Test fun paletteIncludesOnlyMatchingCommandsDistinctFoldersAndFortyLoadedLetters() {
        val rows = List(52) { first.copy(uid = it.toLong(), date = it.toLong(), to = "filed@example.test") }
        val choices = mailCommands(" filed ", listOf("INBOX", "Filed", "Filed"), rows)
        assertEquals(41, choices.size)
        assertEquals(MailChoice.Folder("Filed"), choices.first())
        assertEquals(MailChoice.Message(rows.last()), choices[1])
        assertEquals(MailChoice.Message(rows[12]), choices.last())
        assertEquals(listOf(MailChoice.Action(MailAction.Write)), mailCommands("SchreIB", emptyList(), emptyList()))
        assertTrue(mailCommands("absent", listOf("INBOX"), rows).isEmpty())
    }

    @Test fun pendingFoldersCannotSilentlyReplaceAChosenMessage() {
        val message = MailChoice.Message(first)
        val folder = MailChoice.Folder(first.subject)
        val waiting = listOf(message)
        val ready = listOf(folder, message)
        assertEquals(-1, paletteIndex(waiting, null, loading = true))
        assertEquals(0, paletteIndex(waiting, message, loading = true))
        assertEquals(1, paletteIndex(ready, message, loading = false))
        assertEquals(-1, paletteIndex(listOf(folder), message, loading = false))
        assertEquals(0, paletteIndex(ready, null, loading = false))
        assertEquals(0, paletteIndex(listOf(MailChoice.Action(MailAction.Write)), null, loading = true))
        assertEquals(-1, paletteIndex(emptyList(), null, loading = false))
    }

    @Test fun cursorWrapsAtBothEndsAndHasNoActionForAnEmptyPalette() {
        val options = listOf(MailChoice.Folder("A"), MailChoice.Folder("B"), MailChoice.Folder("C"))
        assertNull(paletteStep(emptyList(), -1, 1))
        assertEquals(options.first(), paletteStep(options, -1, 1))
        assertEquals(options.last(), paletteStep(options, -1, -1))
        assertEquals(options.first(), paletteStep(options, 2, 1))
        assertEquals(options.last(), paletteStep(options, 0, -1))
        assertEquals(options[1], paletteStep(options, 2, -1))
    }

    @Test fun mixedTouchAndKeyboardSelectionCannotRedirectAnAction() {
        val selection = InboxSelection()
        selection.replace(setOf(second.uid))
        assertTrue(selection.extend(sorted, null, 1))
        assertEquals(setOf(second.uid, third.uid), selection.ids)
        assertEquals(third.uid, selection.cursor)
        selection.replace(setOf(first.uid, third.uid))
        assertNull(selection.cursor)
        assertFalse(selection.extend(sorted, null, 1))
        assertEquals(setOf(first.uid, third.uid), selection.ids)
        selection.clear()
        assertTrue(selection.extend(sorted, second.uid, -1))
        assertFalse(selection.extend(sorted.drop(1), null, 1))
        assertTrue(selection.ids.isEmpty())
        assertNull(selection.cursor)
        assertTrue(selection.extend(sorted, null, 1))
        assertEquals(setOf(first.uid), selection.ids)
        selection.prompt = InboxChange.Move
        selection.target = "Filed"
        selection.clear()
        assertNull(selection.prompt)
        assertNull(selection.target)
        assertNull(selection.cursor)
    }

    @Test fun selectedCommandsUseCurrentRowsAndKeepDestructiveActionsOutOfBatchKeys() {
        val both = setOf(first.uid, second.uid)
        assertEquals(InboxChange.Star, selectedChange(MailShortcut.Star, both, sorted))
        assertEquals(InboxChange.Unstar, selectedChange(MailShortcut.Star, both, sorted.map { it.copy(starred = true) }))
        assertEquals(InboxChange.Read, selectedChange(MailShortcut.Read, both, sorted))
        assertEquals(InboxChange.Unread, selectedChange(MailShortcut.Read, both, sorted.map { it.copy(read = true) }))
        assertEquals(InboxChange.Archive, selectedChange(MailShortcut.Archive, both, sorted))
        assertEquals(InboxChange.Move, selectedChange(MailShortcut.Move, both, sorted))
        assertNull(selectedChange(MailShortcut.Delete, both, sorted))
        assertNull(selectedChange(MailShortcut.Star, both, sorted.drop(1)))
        assertNull(selectedChange(MailShortcut.Archive, emptySet(), sorted))
    }
}
