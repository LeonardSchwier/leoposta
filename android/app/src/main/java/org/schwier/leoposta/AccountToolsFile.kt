package org.schwier.leoposta

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant

internal fun sameMailDomain(email: String, host: String): Boolean {
    val domain = email.substringAfter('@')
    return host.equals(domain, true) || host.endsWith(".$domain", true)
}

internal object AccountSettings {
    const val LIMIT = 5_000_000
    private const val FORMAT = "leoposta-settings"
    private val label = Regex("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")

    private fun host(value: String): Boolean {
        if (value.length !in 3..253 || '.' !in value) return false
        val parts = value.split('.')
        return parts.last().any { it.isLetter() } && parts.all(label::matches)
    }

    private fun account(row: JSONObject, allowStartTls: Boolean): Account {
        val email = (row.opt("email") as? String)?.trim().orEmpty()
        require(email.length <= 254 && validRecipient(email))
        fun server(prefix: String, fallback: Int): Pair<String, Int> {
            val name = (row.opt(prefix + "Host") as? String).orEmpty()
            require(host(name))
            val user = row.opt(prefix + "User") ?: ""
            require(user == "" || user == email)
            val tls = row.opt(prefix + "Tls") ?: true
            require(tls == true || (allowStartTls && tls == false))
            val port = row.opt(prefix + "Port") ?: fallback
            require(port is Int && port in 1..65535)
            return name to port
        }
        val (imap, incoming) = server("imap", 993)
        val (smtp, outgoing) = server("smtp", 465)
        return Account(email, "", imap, smtp, incoming, outgoing, row.optBoolean("imapTls", true), row.optBoolean("smtpTls", true))
    }

    fun export(accounts: List<Account>, colors: Map<Account, AccountColor> = emptyMap()): String {
        val rows = JSONArray()
        for (a in accounts) {
            val row = JSONObject().put("email", a.email)
                .put("imapHost", a.imap).put("imapPort", a.imapPort)
                .put("imapTls", a.imapTls).put("imapUser", a.email)
                .put("smtpHost", a.smtp).put("smtpPort", a.smtpPort)
                .put("smtpTls", a.smtpTls).put("smtpUser", a.email)
            account(row, true)
            colors[a]?.let { row.put("color", it.id) }
            rows.put(row)
        }
        val text = JSONObject().put("format", FORMAT).put("version", 1)
            .put("exported", Instant.now().toString()).put("accounts", rows).toString(2)
        require(text.toByteArray().size <= LIMIT)
        return text
    }

    fun parse(text: String, allowStartTls: Boolean = false): List<Account> =
        preview(text, allowStartTls).map { it.account }

    fun preview(text: String, allowStartTls: Boolean = false): List<AccountAddition> {
        require(text.length <= LIMIT && text.toByteArray().size <= LIMIT)
        var depth = 0
        var quote: Char? = null
        var escaped = false
        for (ch in text) {
            when {
                escaped -> escaped = false
                quote != null && ch == '\\' -> escaped = true
                quote != null -> if (ch == quote) quote = null
                ch == '"' -> quote = ch
                ch == '[' || ch == '{' -> require(++depth <= 32)
                ch == ']' || ch == '}' -> require(--depth >= 0)
                ch == '/' || ch == '#' || ch == '\'' -> error("Invalid JSON")
            }
        }
        require(depth == 0 && quote == null)
        val root = JSONObject(text)
        require(root.opt("format") == FORMAT && root.opt("version") == 1)
        val rows = root.getJSONArray("accounts")
        return (0 until rows.length()).mapNotNull { i ->
            val row = rows.optJSONObject(i) ?: return@mapNotNull null
            val valid = runCatching { account(row, allowStartTls) }.getOrNull() ?: return@mapNotNull null
            AccountAddition(valid, AccountColor.parse(row.opt("color")))
        }.distinctBy { it.account.email.lowercase() }
    }
}
