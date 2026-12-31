package org.schwier.leoposta

import java.util.Properties
import javax.mail.Session
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage
import org.junit.Assert.*
import org.junit.Test

class RulesTest {
    private val letter = Letter(Mail.identity(11, 42), "Team <team@example.invalid>", "Update [Dev]", 0, false, false)
    private fun literal(field: RuleField, value: String) = listOf(RuleCondition(field, RuleOperator.CONTAINS, value))
    private fun headers(row: Letter) = ruleHeaders(MimeMessage(Session.getInstance(Properties())).apply {
        setFrom(InternetAddress(row.from, true))
        subject = row.subject
    })
    private val star = MailRule(true, literal(RuleField.SUBJECT, "[dev]"), RuleAction.STAR)
    private val move = MailRule(true, literal(RuleField.FROM, "TEAM@"), RuleAction.MOVE, "Archive")

    @Test fun firstEnabledLiteralMatchOnly() {
        assertEquals(star, listOf(star, move).matchRule(headers(letter)))
        assertEquals(move, listOf(star.copy(enabled = false), move).matchRule(headers(letter)))
        assertNull(listOf(star.copy(conditions = literal(RuleField.SUBJECT, ".*"))).matchRule(headers(letter)))
    }

    @Test fun aSenderNameCannotStandInForTheActualMailbox() {
        val sender = MailRule(true, literal(RuleField.FROM, "billing@example.test"), RuleAction.MOVE, "Receipts")
        val unrelated = letter.copy(from = "\"billing@example.test\" <other@example.test>")
        assertNull(listOf(sender).matchRule(headers(unrelated)))
        assertEquals(sender, listOf(sender).matchRule(headers(letter.copy(from = "Team <billing@example.test>"))))
    }

    @Test fun disabledOrRemovedRulesAdvanceOnlyAnEstablishedFreshCursor() {
        val fresh = listOf(letter, letter.copy(uid = Mail.identity(11, 45)))
        val baseline = RuleCursor(11, 41)
        for (rules in listOf(emptyList(), listOf(star.copy(enabled = false)))) {
            val state = RuleState(rules, baseline)
            val advanced = state.afterDisabledRefresh(fresh)
            assertEquals(state.copy(cursor = RuleCursor(11, 45)), advanced)
            assertSame(advanced, advanced.afterDisabledRefresh(listOf(letter)))
            assertSame(state, state.afterDisabledRefresh(emptyList()))
            for (frozen in listOf(state.copy(cursor = null), state.copy(pending = 42L),
                state.copy(mailboxChanged = true), state.copy(rules = listOf(star)))) {
                assertSame(frozen, frozen.afterDisabledRefresh(fresh))
            }
            assertEquals(state.copy(mailboxChanged = true),
                state.afterDisabledRefresh(fresh + letter.copy(uid = Mail.identity(12, 49))))
        }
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
        assertThrows(IllegalArgumentException::class.java) { star.copy(conditions = literal(RuleField.SUBJECT, " ")) }
        assertThrows(IllegalArgumentException::class.java) { star.copy(action = RuleAction.KEYWORD, value = "a b") }
        assertThrows(IllegalArgumentException::class.java) { star.copy(action = RuleAction.KEYWORD, value = "\\Seen") }
    }
}
