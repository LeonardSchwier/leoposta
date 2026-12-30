package org.schwier.leoposta

import android.content.Context
import org.json.JSONArray
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.mail.Flags
import javax.mail.Folder

internal enum class RuleField(val label: String) {
    FROM("Absender"), SUBJECT("Betreff"), TO("Empfänger"), CC("Kopie")
}

internal enum class RuleAction(val label: String) {
    MOVE("Verschieben"), STAR("Markieren"), KEYWORD("Schlagwort")
}

internal data class MailRule(
    val enabled: Boolean,
    val field: RuleField,
    val needle: String,
    val action: RuleAction,
    val value: String = ""
) {
    init {
        require(needle.isNotBlank() && needle.length <= 256)
        when (action) {
            RuleAction.MOVE -> require(value.isNotBlank() && !value.equals("INBOX", true) &&
                value.none { it.isISOControl() })
            RuleAction.STAR -> require(value.isEmpty())
            RuleAction.KEYWORD -> require(value.length in 1..64 && value.all {
                it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it in "-_.$"
            })
        }
    }

    override fun toString() = "MailRule(redacted)"
}

internal fun List<MailRule>.matchRule(entry: Letter): MailRule? = firstOrNull { rule ->
    rule.enabled && when (rule.field) {
        RuleField.FROM -> entry.from
        RuleField.SUBJECT -> entry.subject
        RuleField.TO -> entry.to
        RuleField.CC -> entry.cc
    }.contains(rule.needle, ignoreCase = true)
}

internal data class RuleCursor(val validity: Long, val last: Long) {
    init {
        require(validity in 1..0xffffffffL && last in 0..0xffffffffL)
    }

    fun accepts(key: Long) = (key ushr 32) == validity && (key and 0xffffffffL) > last
}

internal data class RuleState(
    val rules: List<MailRule> = emptyList(),
    val cursor: RuleCursor? = null,
    val pending: Long? = null,
    val mailboxChanged: Boolean = false
)

internal object MailRules {
    private fun prefs(c: Context) = c.getSharedPreferences("mail_rules", 0)
    private fun key(a: Account) = "rules-v1-" + monitorKey(a, "INBOX")

    private fun cipher(c: Context, a: Account, iv: ByteArray? = null) =
        Cipher.getInstance("AES/GCM/NoPadding").apply {
            val secret = checkNotNull(Vault.keyFor(c, a))
            if (iv == null) init(Cipher.ENCRYPT_MODE, secret)
            else init(Cipher.DECRYPT_MODE, secret, GCMParameterSpec(128, iv))
            updateAAD(key(a).toByteArray())
        }

    @Synchronized fun load(c: Context, a: Account): RuleState {
        val encoded = prefs(c).getString(key(a), null) ?: return RuleState()
        val bytes = Base64.getDecoder().decode(encoded)
        val plain = cipher(c, a, bytes.copyOfRange(0, 12)).doFinal(bytes, 12, bytes.size - 12)
        val row = JSONArray(plain.decodeToString())
        val items = row.getJSONArray(0)
        val rules = List(items.length()) { i ->
            val item = items.getJSONArray(i)
            MailRule(item.getBoolean(0), RuleField.valueOf(item.getString(1)), item.getString(2),
                RuleAction.valueOf(item.getString(3)), item.getString(4))
        }
        val cursor = if (row.isNull(1)) null else RuleCursor(row.getLong(1), row.getLong(2))
        return RuleState(rules, cursor, if (row.isNull(3)) null else row.getLong(3), row.optBoolean(4))
    }

    @Synchronized private fun commit(c: Context, a: Account, old: RuleState, next: RuleState) {
        check(load(c, a) == old)
        val items = JSONArray()
        for (rule in next.rules) {
            items.put(JSONArray().put(rule.enabled).put(rule.field.name).put(rule.needle)
                .put(rule.action.name).put(rule.value))
        }
        val row = JSONArray().put(items).put(next.cursor?.validity ?: org.json.JSONObject.NULL)
            .put(next.cursor?.last ?: org.json.JSONObject.NULL).put(next.pending ?: org.json.JSONObject.NULL)
            .put(next.mailboxChanged)
        val encrypt = cipher(c, a)
        val bytes = encrypt.iv + encrypt.doFinal(row.toString().toByteArray())
        check(prefs(c).edit().putString(key(a), Base64.getEncoder().encodeToString(bytes)).commit())
    }

    @Synchronized fun remove(context: Context, a: Account) {
        check(prefs(context).edit().remove(key(a)).commit())
    }

    fun save(c: Context, a: Account, old: RuleState, rules: List<MailRule>, start: Boolean): RuleState {
        require(rules.size <= 64)
        val cursor = if (start) Mail.opened(a, "INBOX", Folder.READ_ONLY) { box ->
            val count = box.messageCount
            val last = if (count == 0) 0L else box.getUID(box.getMessage(count)).also { check(it > 0) }
            RuleCursor(box.uidValidity, last)
        } else old.cursor
        val next = if (start) RuleState(rules, cursor) else old.copy(rules = rules)
        commit(c, a, old, next)
        return next
    }

    fun process(context: Context, a: Account, entries: List<Letter>): Boolean {
        var state = load(context, a)
        val cursor = state.cursor ?: return false
        if (state.pending != null || state.mailboxChanged || state.rules.none { it.enabled }) return false
        if (entries.any { (it.uid ushr 32) != cursor.validity }) {
            commit(context, a, state, state.copy(mailboxChanged = true))
            return false
        }
        val latest = entries.maxOfOrNull { Mail.checkedUid(cursor.validity, it.uid) } ?: return false
        if (latest <= cursor.last) return false
        val recentWakes = SnoozeBook(context, a).read()
            .filter { it.moving && it.woken == 0L || it.suppresses(it.messageId, System.currentTimeMillis()) }
            .mapTo(hashSetOf()) { it.messageId }
        var changed = false
        try {
            Mail.opened(a, "INBOX", Folder.READ_WRITE) { box ->
                if (box.uidValidity != cursor.validity) {
                    commit(context, a, state, state.copy(mailboxChanged = true))
                    return@opened
                }
                var low = 1
                var high = box.messageCount + 1
                while (low < high) {
                    val middle = low + (high - low) / 2
                    val uid = box.getUID(box.getMessage(middle))
                    check(uid > 0)
                    if (uid <= cursor.last) low = middle + 1 else high = middle
                }
                if (low > box.messageCount) return@opened
                val messages = box.getMessages(low, minOf(low + 99, box.messageCount))
                val batch = Mail.summaries(box, messages).asReversed()
                var last = cursor.last
                for (entry in batch) {
                    val uid = Mail.checkedUid(cursor.validity, entry.uid)
                    if (uid > latest) break
                    check(uid > last)
                    val rule = if (entry.messageId.trim() in recentWakes) null else state.rules.matchRule(entry)
                    if (rule != null) {
                        val message = with(Mail) { box.lookup(entry.uid) }
                        val started = state.copy(pending = uid)
                        commit(context, a, state, started)
                        state = started
                        when (rule.action) {
                            RuleAction.STAR -> message.setFlag(Flags.Flag.FLAGGED, true)
                            RuleAction.MOVE -> box.moveMessages(arrayOf(message), box.store.getFolder(rule.value))
                            RuleAction.KEYWORD -> {
                                val flags = Flags(rule.value)
                                check(box.permanentFlags.contains(Flags.Flag.USER) || box.permanentFlags.contains(flags))
                                message.setFlags(flags, true)
                            }
                        }
                        changed = true
                        val done = state.copy(cursor = RuleCursor(cursor.validity, uid), pending = null)
                        commit(context, a, state, done)
                        state = done
                    }
                    last = uid
                }
                if (last > checkNotNull(state.cursor).last) {
                    commit(context, a, state, state.copy(cursor = RuleCursor(cursor.validity, last)))
                }
            }
        } catch (e: Exception) {
            if (!changed && state.pending == null) throw e
            return true
        }
        return changed
    }
}
