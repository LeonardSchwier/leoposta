package org.schwier.leoposta

import java.util.UUID
import java.util.concurrent.CancellationException

internal class AlertRecord private constructor(val tag: String, val ticket: String) {
    fun encode(): String = "$tag:$ticket"

    companion object {
        private val uuid = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

        fun valid(ticket: String?): Boolean = ticket != null && uuid.matches(ticket)

        fun issue(previous: AlertRecord? = null): AlertRecord =
            AlertRecord(previous?.tag ?: UUID.randomUUID().toString(), UUID.randomUUID().toString())

        fun parse(value: Any?): AlertRecord? {
            if (value !is String || value.length != 73 || value[36] != ':') return null
            val tag = value.substringBefore(':')
            val ticket = value.substringAfter(':')
            if (!valid(tag) || !valid(ticket) || tag == ticket) return null
            return AlertRecord(tag, ticket)
        }

        fun lookup(records: Map<String, *>, ticket: String): String? {
            if (!valid(ticket)) return null
            return records.entries.singleOrNull { parse(it.value)?.ticket == ticket }?.key
        }
    }
}

internal class AlertTarget(val account: Account, val folder: String)

internal fun selectedAlert(
    key: String,
    accounts: List<Account>,
    folders: (Account) -> Set<String>,
): AlertTarget? {
    var target: AlertTarget? = null
    for (account in accounts) {
        val selected = try {
            folders(account)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            continue
        }
        for (folder in selected) {
            if (folder.isBlank() || monitorKey(account, folder) != key) continue
            if (target != null) return null
            target = AlertTarget(account, folder)
        }
    }
    return target
}
