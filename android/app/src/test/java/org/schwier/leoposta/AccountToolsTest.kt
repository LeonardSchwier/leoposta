package org.schwier.leoposta

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class AccountToolsTest {
    private val a = Account("a@example.invalid", "NeverPutInFile", "imap.example.invalid", "smtp.example.invalid", 1993, 1465)
    private fun file() = JSONObject(AccountSettings.export(listOf(a)))

    @Test fun linuxV1RoundTripExcludesCredentials() {
        val text = AccountSettings.export(listOf(a))
        assertFalse(text.contains(a.password))
        assertFalse(text.contains("password", true))
        assertFalse(file().has("rules"))
        assertFalse(file().has("notifications"))
        assertEquals("leoposta-settings", file().getString("format"))
        val row = file().getJSONArray("accounts").getJSONObject(0)
        row.put("password", "Ignored").put("davUrl", "https://user:Ignored@example.invalid/")
        val input = file().put("accounts", org.json.JSONArray().put(row))
        val preview = AccountSettings.parse(input.toString()).single()
        assertTrue(preview.password.isEmpty())
        assertEquals(a.copy(password = ""), preview)
    }

    @Test fun rejectInvalidFormatOrSize() {
        assertThrows(IllegalArgumentException::class.java) { AccountSettings.parse(file().put("version", 2).toString()) }
        assertThrows(IllegalArgumentException::class.java) { AccountSettings.parse(" ".repeat(5_000_001)) }
    }

    @Test fun unsupportedTlsAndServerFieldsAreOmitted() {
        for ((key, value) in listOf("imapTls" to false, "smtpTls" to false, "imapHost" to "https://a.invalid",
            "smtpHost" to "user@host.invalid", "smtpPort" to 0, "imapPort" to 65536, "imapUser" to "other")) {
            val root = file()
            root.getJSONArray("accounts").getJSONObject(0).put(key, value)
            assertTrue(AccountSettings.parse(root.toString()).isEmpty())
        }
    }

    @Test fun exactDomainBoundary() {
        assertTrue(sameMailDomain(a.email, a.imap))
        assertFalse(sameMailDomain(a.email, "notexample.invalid"))
        assertFalse(sameMailDomain(a.email, "example.invalid.other"))
    }
}
