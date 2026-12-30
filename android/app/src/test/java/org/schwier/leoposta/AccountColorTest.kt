package org.schwier.leoposta

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AccountColorTest {
    private val contract = generateSequence(File(".").absoluteFile) { it.parentFile }
        .map { it.resolve("docs/contracts/account-colors.json") }
        .first { it.isFile }.readText().let(::JSONObject)

    @Test fun linuxPaletteAndResolution() {
        assertEquals(1, contract.getInt("version"))
        val palette = contract.getJSONArray("palette")
        assertEquals(palette.length(), AccountColor.entries.size)
        for ((index, color) in AccountColor.entries.withIndex()) {
            val row = palette.getJSONObject(index)
            assertEquals(row.getString("id"), color.id)
            assertEquals(row.getString("rgb").removePrefix("#").toInt(16), color.rgb)
            assertEquals(color, AccountColor.resolve(index, null))
        }
        val cases = contract.getJSONArray("cases")
        for (index in 0 until cases.length()) {
            val row = cases.getJSONObject(index)
            val chosen = AccountColor.parse(row.opt("chosen"))
            assertEquals(row.getString("expected"), AccountColor.resolve(row.getInt("position"), chosen).id)
        }
    }

    private val first = Account("one@example.test", "Excluded", "imap.example.test", "smtp.example.test", 993, 465)

    @Test fun duplicateSettingsUseTheFirstSupportedAccount() {
        val settings = contract.getJSONObject("settings").toString()
        val expected = AccountAddition(first.copy(password = ""), AccountColor.Teal)
        assertEquals(listOf(expected), AccountSettings.preview(settings, allowStartTls = true))
    }

    @Test fun explicitChoicesStayWithTheirAccountsAndAutomaticIsOmitted() {
        val second = first.copy(email = "two@example.test")
        val third = first.copy(email = "three@example.test")
        val accounts = listOf(first, second, third)
        val text = AccountSettings.export(accounts, mapOf(second to AccountColor.Red, first to AccountColor.Green))
        assertFalse(text.contains(first.password))
        assertFalse(text.contains("password", true))
        val rows = JSONObject(text).getJSONArray("accounts")
        assertEquals("green", rows.getJSONObject(0).getString("color"))
        assertEquals("red", rows.getJSONObject(1).getString("color"))
        assertFalse(rows.getJSONObject(2).has("color"))
        val clean = accounts.map { it.copy(password = "") }
        assertEquals(clean, AccountSettings.parse(text))
        assertEquals(listOf(AccountAddition(clean[0], AccountColor.Green), AccountAddition(clean[1], AccountColor.Red),
            AccountAddition(clean[2])), AccountSettings.preview(text))
    }

    @Test fun firstValidAddressOwnsItsChoice() {
        val root = JSONObject(AccountSettings.export(listOf(first)))
        val source = root.getJSONArray("accounts").getJSONObject(0).toString()
        val rows = JSONArray()
            .put(JSONObject(source).put("imapTls", false).put("color", "blue"))
            .put(JSONObject(source).put("color", "purple"))
            .put(JSONObject(source).put("email", first.email.uppercase()).put("color", "red"))
        root.put("accounts", rows)
        assertEquals(AccountColor.Purple, AccountSettings.preview(root.toString()).single().color)
        assertEquals(AccountColor.Blue, AccountSettings.preview(root.toString(), true).single().color)
    }

    @Test fun invalidChoicesKeepAnAutomaticAccount() {
        val root = JSONObject(AccountSettings.export(listOf(first)))
        val row = root.getJSONArray("accounts").getJSONObject(0)
        for (value in listOf(JSONObject.NULL, true, 1, JSONArray().put("blue"), JSONObject(), "RED", "#3584e4", " teal ")) {
            row.put("color", value)
            assertNull(AccountColor.parse(value))
            assertEquals(AccountAddition(first.copy(password = "")), AccountSettings.preview(root.toString()).single())
        }
    }
}
