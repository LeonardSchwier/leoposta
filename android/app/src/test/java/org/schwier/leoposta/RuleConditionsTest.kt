package org.schwier.leoposta

import java.io.File
import java.util.Properties
import javax.mail.Message
import javax.mail.Session
import javax.mail.internet.InternetAddress
import javax.mail.internet.MimeMessage
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RuleConditionsTest {
    private val reader = Session.getInstance(Properties())

    private fun message(from: String) = MimeMessage(reader).apply {
        setFrom(InternetAddress(from, true))
        subject = "Quarterly statement"
    }

    private fun values(field: RuleField, test: RuleOperator, value: String) =
        MailRule(true, listOf(RuleCondition(field, test, value)), RuleAction.STAR)

    @Test fun headerActionsMatchTheSharedLinuxExamples() {
        val file = generateSequence(File(requireNotNull(System.getProperty("user.dir"))).absoluteFile) { it.parentFile }
            .map { it.resolve("docs/contracts/inbox-rules.json") }.first { it.isFile }
        val root = JSONObject(file.readText())
        assertEquals(1, root.getInt("version"))
        val entries = root.getJSONArray("rules")
        val rules = List(entries.length()) { i ->
            val item = entries.getJSONObject(i)
            val action = item.getJSONObject("action")
            val conditions = item.getJSONArray("conditions")
            MailRule(item.getBoolean("enabled"), List(conditions.length()) { j ->
                val row = conditions.getJSONObject(j)
                RuleCondition(RuleField.valueOf(row.getString("field").uppercase()),
                    RuleOperator.valueOf(row.getString("operator").uppercase()), row.getString("value"))
            }, when (action.getString("type")) {
                "move" -> RuleAction.MOVE
                "flag" -> RuleAction.STAR
                "label" -> RuleAction.KEYWORD
                else -> error("Unexpected action")
            }, action.optString("value"))
        }
        assertEquals(RuleOperator.entries.toSet(), rules.flatMap { it.conditions }.map { it.operator }.toSet())
        assertEquals(RuleField.entries.toSet(), rules.flatMap { it.conditions }.map { it.field }.toSet())
        val examples = root.getJSONArray("arrivals")
        assertTrue(examples.length() >= 9)
        for (i in 0 until examples.length()) {
            val item = examples.getJSONObject(i)
            val letter = MimeMessage(reader).apply {
                setFrom(InternetAddress(item.getString("fromAddress"), item.getString("from"), "UTF-8"))
                subject = item.getString("subject")
                for (field in listOf("to", "cc")) {
                    val array = item.getJSONArray(field)
                    val type = if (field == "to") Message.RecipientType.TO else Message.RecipientType.CC
                    for (j in 0 until array.length()) addRecipient(type, InternetAddress(array.getString(j)))
                }
            }
            val winner = rules.matchRule(ruleHeaders(letter))
            if (item.isNull("expected")) assertNull("Arrival $i", winner)
            else assertEquals("Arrival $i", item.getString("expected"), entries.getJSONObject(rules.indexOf(requireNotNull(winner))).getString("id"))
        }
    }

    @Test fun senderIsNotASubstituteForAnAbsentOrAmbiguousFromHeader() {
        val msg = message("someone@example.test")
        msg.sender = InternetAddress("agent@example.test")
        assertEquals("someone@example.test", ruleHeaders(msg).from)
        msg.removeHeader("From")
        fun noMatch() {
            val headers = ruleHeaders(msg)
            assertNull(listOf(values(RuleField.FROM, RuleOperator.EQUALS, "agent@example.test")).matchRule(headers))
            assertNull(listOf(values(RuleField.FROM, RuleOperator.NOT_EQUALS, "other@example.test")).matchRule(headers))
            assertNull(headers.from)
        }
        noMatch()
        msg.addHeader("From", "agent@example.test")
        msg.addHeader("From", "other@example.test")
        noMatch()
    }

    @Test fun unusableAddressesCannotSatisfyEvenNegativePredicates() {
        val msg = message("someone@example.test")
        msg.removeHeader("From")
        val missing = ruleHeaders(msg)
        assertNull(missing.from)
        for (mode in RuleOperator.entries)
            assertNull(listOf(values(RuleField.FROM, mode, "other")).matchRule(missing))
        msg.setFrom(InternetAddress("Group: person@example.test;"))
        assertNull(ruleHeaders(msg).from)
        val invalid = InternetAddress("Friends:person@example.test;")
        msg.addRecipient(Message.RecipientType.TO, invalid)
        assertNull(ruleHeaders(msg).to)
        assertEquals("", ruleHeaders(msg).cc)
        assertNull(listOf(values(RuleField.TO, RuleOperator.NOT_EQUALS, "other")).matchRule(ruleHeaders(msg)))
        assertNotNull(listOf(values(RuleField.SUBJECT, RuleOperator.CONTAINS, "Statement")).matchRule(ruleHeaders(msg)))
    }

    @Test fun validationRejectsEmptyOversizedAndMultilineConditions() {
        for (text in listOf("", " ", "\n", "a\r\nb", "a\u0000b", "a".repeat(257))) {
            assertThrows(IllegalArgumentException::class.java) {
                RuleCondition(RuleField.SUBJECT, RuleOperator.CONTAINS, text)
            }
        }
        val ok = RuleCondition(RuleField.FROM, RuleOperator.ENDS_WITH, "x".repeat(256))
        assertEquals(20, MailRule(true, List(20) { ok }, RuleAction.STAR).conditions.size)
        for (size in listOf(0, 21)) assertThrows(IllegalArgumentException::class.java) {
            MailRule(true, List(size) { ok }, RuleAction.STAR)
        }
        assertFalse(ok.toString().contains(ok.needle))
        assertFalse(ruleHeaders(message("person@example.test")).toString().contains("example.test"))
    }
}
