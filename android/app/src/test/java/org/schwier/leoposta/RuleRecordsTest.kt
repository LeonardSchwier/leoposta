package org.schwier.leoposta

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test

class RuleRecordsTest {
    private val legacy = """[false,"FROM","a.b","MOVE","Archive"]"""
    private val condition = """["SUBJECT","NOT_EQUALS","needle"]"""
    private val current = """[true,[$condition],"STAR",""]"""

    private fun reject(value: String) {
        assertThrows(IllegalArgumentException::class.java) { RuleRecords.decode(value) }
    }

    private fun item(count: Int) = "[false,[" + List(count) { condition }.joinToString(",") + "],\"STAR\",\"\"]"

    private fun state(items: List<String>) = "[[" + items.joinToString(",") + "],null,null,null,false]"

    @Test fun legacyRulesKeepLiteralTextCursorAndPendingWithOrWithoutChangedFlag() {
        val expected = MailRule(false, listOf(RuleCondition(RuleField.FROM, RuleOperator.CONTAINS, "a.b")),
            RuleAction.MOVE, "Archive")
        for (suffix in listOf("", ",false", ",true")) {
            val result = RuleRecords.decode("[[$legacy],11,42,45$suffix]")
            assertEquals(RuleState(listOf(expected), RuleCursor(11, 42), 45L, suffix == ",true"), result)
            assertEquals(result, RuleRecords.decode(RuleRecords.encode(result)))
            val stored = JSONArray(RuleRecords.encode(result))
            assertEquals(5, stored.length())
            val rule = stored.getJSONArray(0).getJSONArray(0)
            assertEquals(4, rule.length())
            assertEquals("CONTAINS", rule.getJSONArray(1).getJSONArray(0).getString(1))
        }
        assertEquals(RuleState(), RuleRecords.decode("[[],null,null,null]"))
    }

    @Test fun oldControlCharactersDoNotInvalidateUnrelatedRulesOrLoseStoredProgress() {
        for (text in listOf("A\tB", "A\nB", "A\r\nB", "A\u0000B")) {
            val original = JSONArray().put(false).put("SUBJECT").put(text).put("STAR").put("")
            val state = RuleRecords.decode("[[$original,$current],11,42,45,false]")
            assertEquals(2, state.rules.size)
            assertEquals(text, state.rules[0].conditions.single().needle)
            assertEquals("needle", state.rules[1].conditions.single().needle)
            assertEquals(RuleCursor(11, 42), state.cursor)
            assertEquals(45L, state.pending)
            assertEquals(state, RuleRecords.decode(RuleRecords.encode(state)))
        }
    }

    @Test fun allFieldsOperatorsAndActionsRoundTripInOrder() {
        val conditions = RuleOperator.entries.flatMap { op ->
            RuleField.entries.map { field -> RuleCondition(field, op, " Maß, \"A\" \\ . ") }
        }
        val rules = conditions.chunked(10).mapIndexed { i, group ->
            when (i) {
                0 -> MailRule(false, group, RuleAction.MOVE, "Reports")
                1 -> MailRule(true, group, RuleAction.KEYWORD, "Label-1")
                else -> MailRule(true, group, RuleAction.STAR)
            }
        }
        val original = RuleState(rules, RuleCursor(4294967295L, 4294967294L), 4294967295L, true)
        val wire = RuleRecords.encode(original)
        assertEquals(original, RuleRecords.decode(wire))
        val items = JSONArray(wire).getJSONArray(0)
        for ((i, rule) in rules.withIndex()) {
            val item = items.getJSONArray(i)
            assertEquals(rule.enabled, item.get(0))
            assertEquals(rule.action.name, item.get(2))
            assertEquals(rule.value, item.get(3))
            val parts = item.getJSONArray(1)
            assertEquals(rule.conditions.size, parts.length())
            rule.conditions.forEachIndexed { index, part ->
                val row = parts.getJSONArray(index)
                assertEquals(3, row.length())
                assertEquals(part.field.name, row.get(0))
                assertEquals(part.operator.name, row.get(1))
                assertEquals(part.needle, row.get(2))
            }
        }
        assertEquals(RuleState(), RuleRecords.decode(RuleRecords.encode(RuleState())))
    }

    @Test fun malformedRulesRejectTheWholeStoreWithoutFallback() {
        val invalid = listOf("null", "[]", "[false]", legacy.replace("false", "\"false\""),
            legacy.replace("\"a.b\"", "1"), legacy.replace("FROM", "BODY"), legacy.replace("Archive", "INBOX"),
            current.replace("true", "\"true\""), current.replace("true", "1"), current.replace("true", "null"),
            current.replace(condition, ""), current.replace(condition, "null"), current.replace(condition, "\"FROM\""),
            current.replace(condition, """["FROM","CONTAINS"]"""), current.replace(condition, """["FROM","CONTAINS","a","b"]"""),
            current.replace("NOT_EQUALS", "REGEX"), current.replace("SUBJECT", "UNKNOWN"), current.replace("needle", "  "),
            current.replace("\"needle\"", "42"), current.replace("STAR", "EXEC"), current.replace("\"\"", "false"),
            current.replace("\"\"", "\"target\""), current.replace("STAR", "KEYWORD"), current.dropLast(1) + ",null]")
        for (bad in invalid) reject(state(listOf(legacy, bad, current)))
    }

    @Test fun cursorNumbersBooleansAndRecordShapeAreStrict() {
        for (wire in listOf("", "null", "{}", "[]", "[[],null,null]", "[[],null,null,null,false,0]",
            "[[],null,null,null,false] trailing", "[null,null,null,null,false]", "[[],null,1,null,false]",
            "[[],1,null,null,false]", "[[],null,null,1,false]", "[[],0,1,null,false]", "[[],1,-1,null,false]",
            "[[],1,1,0,false]", "[[],1,1,1,false]", "[[],1,2,1,false]", "[[],1,1,4294967296,false]",
            "[[],1,1,null,\"false\"]", "[[],1,1,null,1]", "[[],1,1,null,null]")) reject(wire)
        for (bad in listOf("\"2\"", "2.0", "2e0", "true", "4294967296", "18446744073709551618")) {
            reject("[[],$bad,0,null,false]")
            reject("[[],1,$bad,null,false]")
            reject("[[],1,0,$bad,false]")
        }
    }

    @Test fun comparisonAndRuleLimitsIncludeDisabledAndLegacyRows() {
        val exact = List(64) { item(2) }
        val maximum = RuleRecords.decode(state(exact))
        assertEquals(64, maximum.rules.size)
        assertEquals(128, maximum.rules.sumOf { it.conditions.size })
        assertEquals(maximum, RuleRecords.decode(RuleRecords.encode(maximum)))
        assertEquals(20, RuleRecords.decode(state(listOf(item(20)))).rules.single().conditions.size)
        val literal = "x".repeat(256)
        val full = RuleRecords.decode(state(listOf(current.replace("needle", literal), legacy.replace("a.b", literal))))
        assertTrue(full.rules.all { it.conditions.single().needle == literal })
        reject(state(List(65) { legacy }))
        reject(state(listOf(item(21))))
        reject(state(List(6) { item(20) } + List(9) { legacy }))
        reject(state(listOf(current.replace("needle", literal + "y"))))
        reject(state(listOf(legacy.replace("a.b", literal + "y"))))
        assertThrows(IllegalArgumentException::class.java) {
            RuleRecords.encode(maximum.copy(rules = maximum.rules + maximum.rules.first()))
        }
        assertThrows(IllegalArgumentException::class.java) {
            RuleRecords.encode(maximum.copy(rules = maximum.rules.dropLast(1) + maximum.rules.first().copy(
                conditions = List(3) { maximum.rules.first().conditions.first() })))
        }
    }
}
