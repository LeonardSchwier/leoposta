package org.schwier.leoposta

import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener

internal object RuleRecords {
    private fun validate(state: RuleState) {
        require(state.rules.size <= 64)
        var total = 0
        for (rule in state.rules) {
            require(rule.conditions.size in 1..20)
            total += rule.conditions.size
            require(total <= 128)
            require(rule.conditions.all { it.needle.isNotBlank() && it.needle.length <= 256 })
        }
        state.pending?.let { uid ->
            val cursor = requireNotNull(state.cursor)
            require(uid > cursor.last && uid <= 0xffffffffL)
        }
    }

    fun encode(state: RuleState): String {
        validate(state)
        val items = JSONArray()
        for (rule in state.rules) {
            if (rule.conditions.any { it.legacyControl }) {
                val literal = rule.conditions.single()
                items.put(JSONArray().put(rule.enabled).put(literal.field.name).put(literal.needle)
                    .put(rule.action.name).put(rule.value))
                continue
            }
            val conditions = JSONArray()
            for (part in rule.conditions) {
                conditions.put(JSONArray().put(part.field.name).put(part.operator.name).put(part.needle))
            }
            items.put(JSONArray().put(rule.enabled).put(conditions).put(rule.action.name).put(rule.value))
        }
        return JSONArray().put(items).put(state.cursor?.validity ?: JSONObject.NULL)
            .put(state.cursor?.last ?: JSONObject.NULL).put(state.pending ?: JSONObject.NULL)
            .put(state.mailboxChanged).toString()
    }

    private fun JSONArray.text(index: Int) = requireNotNull(get(index) as? String)

    private fun JSONArray.flag(index: Int) = requireNotNull(get(index) as? Boolean)

    private fun JSONArray.uid(index: Int): Long? = when (val value = get(index)) {
        is Int -> value.toLong()
        is Long -> value
        JSONObject.NULL -> null
        else -> throw IllegalArgumentException()
    }

    private fun condition(record: JSONArray): RuleCondition {
        require(record.length() == 3)
        return RuleCondition(RuleField.valueOf(record.text(0)), RuleOperator.valueOf(record.text(1)), record.text(2))
    }

    private fun rule(item: JSONArray): MailRule {
        val enabled = item.flag(0)
        return when (item.length()) {
            5 -> {
                val literal = RuleCondition.fromLegacy(RuleField.valueOf(item.text(1)), item.text(2))
                MailRule(enabled, listOf(literal), RuleAction.valueOf(item.text(3)), item.text(4))
            }
            4 -> {
                val parts = item.getJSONArray(1)
                require(parts.length() in 1..20)
                val conditions = List(parts.length()) { condition(parts.getJSONArray(it)) }
                MailRule(enabled, conditions, RuleAction.valueOf(item.text(2)), item.text(3))
            }
            else -> throw IllegalArgumentException()
        }
    }

    fun decode(value: String): RuleState = try {
        val input = JSONTokener(value)
        val row = requireNotNull(input.nextValue() as? JSONArray)
        require(input.nextClean() == '\u0000' && row.length() in 4..5)
        val items = row.getJSONArray(0)
        require(items.length() <= 64)
        val rules = List(items.length()) { rule(items.getJSONArray(it)) }
        val validity = row.uid(1)
        val last = row.uid(2)
        require((validity == null) == (last == null))
        val cursor = validity?.let { RuleCursor(it, requireNotNull(last)) }
        RuleState(rules, cursor, row.uid(3), row.length() == 5 && row.flag(4)).also(::validate)
    } catch (_: JSONException) {
        throw IllegalArgumentException()
    } catch (_: IllegalArgumentException) {
        throw IllegalArgumentException()
    }
}
