package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class CommandTest {
    @Test fun paletteSearchIsBoundedToLoadedFolderAndSupportsSenderAndRecipient() {
        val letters = List(46) { Letter(it.toLong(), "Who", "Message", 1000L + it, false, false, to = "reader@example.test") }
        assertEquals(40, commandLetters(letters, "who").size)
        assertEquals(45L, commandLetters(letters, "READER").first().uid)
        assertTrue(commandLetters(emptyList(), "Message").isEmpty())
        assertTrue(commandLetters(letters, "Absent").isEmpty())
    }
}
