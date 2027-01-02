package org.schwier.leoposta

internal class ManualAccountError(val detail: String) : IllegalArgumentException(detail)

private val serverLabel = Regex("[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?")

private fun serverName(input: String): String {
    val name = input.trim()
    if (input.any { it.isISOControl() } || name.length !in 1..253 ||
        name.split('.').any { !serverLabel.matches(it) }) throw ManualAccountError("Server und Ports prüfen.")
    return name
}

private fun serverPort(input: String): Int {
    val port = input.toIntOrNull()
    if (port == null || port !in 1..65535 || input.any { it !in '0'..'9' }) {
        throw ManualAccountError("Server und Ports prüfen.")
    }
    return port
}

internal fun manualAccount(
    accounts: List<Account>,
    email: String,
    password: String,
    imap: String,
    smtp: String,
    incoming: String,
    outgoing: String,
    imapTls: Boolean,
    smtpTls: Boolean
): Account {
    val login = email.trim()
    if (!validRecipient(login) || password.isEmpty()) throw ManualAccountError("Adresse und Passwort prüfen.")
    if (accounts.any { it.email.equals(login, true) }) throw ManualAccountError("Dieses Konto existiert bereits.")
    return Account(login, password, serverName(imap), serverName(smtp), serverPort(incoming), serverPort(outgoing),
        imapTls, smtpTls)
}
