package org.schwier.leoposta

import java.time.LocalDate
import org.junit.Assert.*
import org.junit.Test

class MailCopyChoiceTest {
    private val saved = MailCopyIndex("1".repeat(32), 12, 1, listOf(
        MailCopyFolder("INBOX", 1, 3, 2, 2048, false),
        MailCopyFolder("Archive", 2, 5000, 0, 6000000, true)
    ))

    @Test fun inboxIsAlwaysSelectedAndNewCopiesStartSmall() {
        val choice = MailCopyChoice(listOf("Inbox", "Travel", "TRAVEL", "inbox", "Travel"), null)
        assertEquals(listOf("INBOX", "Travel", "TRAVEL"), choice.names)
        assertEquals(listOf("INBOX"), choice.selection.folders)
        assertEquals(3, choice.selection.months)
        assertFalse(choice.canToggle("INBOX"))
        assertFalse(choice.canToggle("Other"))
        assertTrue(choice.canToggle("TRAVEL"))
        assertEquals(listOf("INBOX", "TRAVEL"), choice.toggled("TRAVEL").selection.folders)
        assertEquals(listOf("INBOX"), choice.selection.folders)
        assertThrows(IllegalArgumentException::class.java) { choice.toggled("INBOX") }
    }

    @Test fun aSavedFolderIsNotSilentlyDroppedWhenDiscoveryChanges() {
        val choice = MailCopyChoice(listOf("Travel", "inbox", "Bad\rName", "X".repeat(501)), saved)
        assertEquals(listOf("INBOX", "Archive", "Travel"), choice.names)
        assertEquals(listOf("INBOX", "Archive"), choice.selection.folders)
        assertTrue(choice.omitted)
        assertEquals(12, choice.selection.months)
        val edited = choice.toggled("Archive").toggled("Travel").months(3)
        assertEquals(listOf("INBOX", "Travel"), edited.selection.folders)
        assertEquals("Ab 28.02.2027 · 2 Ordner", edited.summary(LocalDate.of(2027, 5, 31)))
        assertEquals("Alle Nachrichten · 1 Ordner", edited.toggled("Travel").months(0).summary(LocalDate.now()))
        assertThrows(IllegalArgumentException::class.java) { edited.months(2) }
    }

    @Test fun aFullSelectionStillAllowsExclusionAndAddingADifferentFolder() {
        var choice = MailCopyChoice((1..100).map(Int::toString), null)
        for (i in 1..99) choice = choice.toggled(i.toString())
        assertFalse(choice.canToggle("100"))
        assertTrue(choice.canToggle("99"))
        assertTrue(choice.toggled("99").canToggle("100"))
        assertThrows(IllegalArgumentException::class.java) { choice.toggled("100") }
    }

    @Test fun encryptedPayloadUsageAndMissingContentAreReportedIndependently() {
        val info = MailCopySummary(saved.folders)
        assertEquals(5003, info.listed)
        assertEquals(2, info.available)
        assertEquals(5001, info.missing)
        assertEquals(6002048L, info.bytes)
        assertTrue(info.truncated)
        assertEquals("2 von 5.003 Nachrichten offline", info.counts)
        assertEquals("6.002.048 Byte verschlüsselt", info.storage)
        assertEquals("1 von 1 Nachricht offline", MailCopySummary(
            listOf(MailCopyFolder("INBOX", 1, 1, 1, 100, false))).counts)
    }
}
