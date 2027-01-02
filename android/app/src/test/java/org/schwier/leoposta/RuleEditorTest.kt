package org.schwier.leoposta

import org.junit.Assert.*
import org.junit.Test

class RuleEditorTest {
    private val criteria = listOf(
        RulePart(RuleField.FROM, RuleOperator.EQUALS, "billing@example.test"),
        RulePart(RuleField.SUBJECT, RuleOperator.STARTS_WITH, "invoice ")
    )

    private fun build(parts: List<RulePart> = criteria, target: String = "Receipts", occupied: Int = 0) =
        buildRule(false, parts, RuleAction.MOVE, target, listOf("INBOX", "Receipts"), occupied)

    @Test fun aMissingMoveDestinationCannotBeReactivatedUntilItIsAvailable() {
        val folders = listOf("INBOX", "Receipts")
        val removed = requireNotNull(build())
        assertFalse(removed.canToggle(listOf("INBOX", "Other")))
        assertTrue(removed.canToggle(folders))
        assertTrue(removed.copy(enabled = true).canToggle(emptyList()))
        assertTrue(removed.copy(action = RuleAction.STAR, value = "").canToggle(emptyList()))
    }

    @Test fun anEditPreservesOrderStatusAndDeliberateSpaces() {
        val edited = requireNotNull(build(occupied = 126))
        assertFalse(edited.enabled)
        assertEquals(RuleAction.MOVE, edited.action)
        assertEquals("Receipts", edited.value)
        assertEquals(criteria, edited.conditions.map { RulePart(it.field, it.operator, it.needle) })
        assertFalse(criteria.toString().contains("billing"))
    }

    @Test fun addingOrChangingAConditionCannotBroadenAnIncompleteRule() {
        assertNull(build(emptyList()))
        assertNull(build(criteria + RulePart()))
        assertNull(build(occupied = 127))
        assertNull(build(List(21) { criteria.first() }))
        assertNull(build(listOf(criteria.first().copy(needle = "x".repeat(257)))))
        assertNull(build(target = "Missing"))
        assertNull(build(target = "INBOX"))
        assertNull(buildRule(true, criteria, RuleAction.KEYWORD, "a".repeat(65), emptyList(), 0))
        assertEquals("a".repeat(64), buildRule(true, criteria, RuleAction.KEYWORD,
            "a".repeat(64), emptyList(), 0)?.value)
    }
}
