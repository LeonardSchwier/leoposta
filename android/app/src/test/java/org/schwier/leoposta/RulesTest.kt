package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class RulesTest {
    private val letter = Letter(Mail.identity(11, 42), "Team <team@example.invalid>", "Update [Dev]", 0, false, false)
    private val star = MailRule(true, RuleField.SUBJECT, "[dev]", RuleAction.STAR)
    private val move = MailRule(true, RuleField.FROM, "TEAM@", RuleAction.MOVE, "Archive")

    @Test fun firstEnabledLiteralMatchOnly() {
        assertEquals(star, listOf(star, move).matchRule(letter))
        assertEquals(move, listOf(star.copy(enabled = false), move).matchRule(letter))
        assertNull(listOf(star.copy(needle = ".*")).matchRule(letter))
    }

    @Test fun baselineNeverReplaysAndUidValidityMustMatch() {
        val cursor = RuleCursor(11, 42)
        assertFalse(cursor.accepts(letter.uid))
        assertFalse(cursor.accepts(Mail.identity(11, 1)))
        assertFalse(cursor.accepts(Mail.identity(12, 43)))
        assertTrue(cursor.accepts(Mail.identity(11, 43)))
        assertTrue(RuleCursor(11, 0).accepts(letter.uid))
    }

    @Test fun rejectInvalidTargets() {
        assertThrows(IllegalArgumentException::class.java) { move.copy(value = "inbox") }
        assertThrows(IllegalArgumentException::class.java) { star.copy(needle = " ") }
        assertThrows(IllegalArgumentException::class.java) { star.copy(action = RuleAction.KEYWORD, value = "a b") }
        assertThrows(IllegalArgumentException::class.java) { star.copy(action = RuleAction.KEYWORD, value = "\\Seen") }
    }
}
