package org.schwier.leoposta

import java.security.cert.CertificateException
import java.util.concurrent.CancellationException
import javax.mail.AuthenticationFailedException
import javax.mail.MessagingException
import javax.net.ssl.SSLException

internal enum class StatusService(val label: String) {
    Incoming("Posteingang"),
    Outgoing("Versand (Anmeldung)"),
    Contacts(DavKind.Contact.label),
    Calendar(DavKind.Event.label),
    Tasks(DavKind.Task.label);

    companion object {
        fun forKind(kind: DavKind) = when (kind) {
            DavKind.Contact -> Contacts
            DavKind.Event -> Calendar
            DavKind.Task -> Tasks
        }
    }
}

internal class DavAccessDenied(val loginRequired: Boolean) : IllegalStateException()

private class UnverifiedSmtpLogin : Exception()

internal fun verifySmtpLogin(offered: (String) -> Boolean) {
    if (!offered("AUTH") && !offered("AUTH=LOGIN")) throw UnverifiedSmtpLogin()
}

internal fun <T : AutoCloseable> connectedStatus(
    checkActive: () -> Unit, connect: () -> T, probe: (T) -> Unit
) {
    checkActive()
    connect().use {
        checkActive()
        probe(it)
    }
}

private fun connectionAdvice(error: Exception): String {
    val causes = ArrayList<Throwable>()
    var cause: Throwable? = error
    while (cause != null && causes.size < 12 && causes.none { it === cause }) {
        if (cause is CancellationException) throw cause
        if (cause is InterruptedException) throw CancellationException().apply { initCause(cause) }
        causes.add(cause)
        cause = cause.cause ?: (cause as? MessagingException)?.nextException
    }
    return when {
        causes.any { it is SSLException || it is CertificateException } ->
            "TLS-Verbindung fehlgeschlagen. Servername und Zertifikat prüfen."
        causes.any { it is AuthenticationFailedException || it is DavAccessDenied && it.loginRequired } ->
            "Anmeldung abgelehnt. Zugangsdaten prüfen."
        causes.any {
            it.javaClass == MessagingException::class.java &&
                it.message == "STARTTLS is required but host does not support STARTTLS" ||
                it is com.sun.mail.iap.ProtocolException && it.message == "STARTTLS required but not supported by server"
        } -> "STARTTLS fehlt. Server, Port und Verschlüsselung prüfen."
        causes.any { it is UnverifiedSmtpLogin } -> "Anmeldung nicht bestätigt. Der Server bietet keine SMTP-Anmeldung an."
        causes.any { it is DavAccessDenied } -> "Zugriff verweigert. Berechtigung für die Sammlung prüfen."
        canReadMailCopy(error) -> "nicht erreichbar. Netzwerk und Server prüfen."
        else -> "Prüfung fehlgeschlagen. Servereinstellungen prüfen."
    }
}

internal fun accountCheck(service: StatusService, checkActive: () -> Unit, probe: () -> Unit): String {
    checkActive()
    val result = try {
        probe()
        "erreichbar"
    } catch (e: Exception) {
        connectionAdvice(e)
    }
    checkActive()
    return "${service.label} · $result"
}

internal fun mailStatus(copy: MailCopyIndex?): String {
    if (copy == null) return "Offline lesen · keine manuelle Kopie"
    val available = copy.folders.sumOf { it.available }
    val total = copy.folders.sumOf { it.listed }
    return buildString {
        append("Offline lesen · $available von $total Nachrichten mit Inhalt.")
        if (available < total) append(" Für die übrigen Nachrichten ist eine Verbindung nötig.")
        if (copy.folders.any { it.truncated }) append(" Mindestens ein Ordner ist auf 5.000 Einträge begrenzt.")
    }
}

internal fun flagStatus(edits: List<FlagEdit>): String {
    val read = edits.count { it.seen }
    val starred = edits.size - read
    return "Ausstehende Änderungen · Lesestatus $read · Markierungen $starred" +
        if (edits.isEmpty()) "" else ". Zum Abgleich den betreffenden Ordner aktualisieren."
}

internal fun davStatus(kind: DavKind, changes: List<OfflineMark>): String {
    val pending = changes.count { it == OfflineMark.Ready }
    val uncertain = changes.count { it == OfflineMark.Verify }
    val conflicts = changes.count { it == OfflineMark.Conflict }
    val detail = "offen $pending · unbestätigt $uncertain · Konflikte $conflicts"
    return "${kind.label} offline · $detail" +
        if (changes.isEmpty()) "" else ". Änderungen unter „Offline-Kopie“ prüfen."
}

internal enum class DeliveryCondition(val label: String) {
    Waiting("geplant"),
    Running("läuft"),
    NoJob("ohne Auftrag"),
    Unconfirmed("unbestätigt"),
    MissingSent("Gesendet-Kopie fehlt"),
    Damaged("nicht lesbar")
}

internal fun deliveryCondition(due: Long, uncertain: Boolean?, owned: Boolean, active: Boolean) = when {
    active -> DeliveryCondition.Running
    uncertain == null -> DeliveryCondition.Damaged
    due == -1L -> DeliveryCondition.MissingSent
    due <= 0L -> DeliveryCondition.Damaged
    uncertain -> DeliveryCondition.Unconfirmed
    owned -> DeliveryCondition.Waiting
    else -> DeliveryCondition.NoJob
}

internal fun deliverySummary(rows: List<DeliveryCondition>, total: Int): String {
    require(total >= rows.size)
    if (total == 0) return "Geplanter Versand · keine Einträge"
    val counts = rows.groupingBy { it }.eachCount()
    val parts = DeliveryCondition.entries.mapNotNull { state -> counts[state]?.let { "${state.label} $it" } }
    return buildString {
        append("Geplanter Versand · ")
        append((parts + listOfNotNull(if (total > rows.size) "ungeprüft ${total - rows.size}" else null)).joinToString(" · "))
        if (rows.any { it == DeliveryCondition.Unconfirmed || it == DeliveryCondition.MissingSent }) {
            append(". Vor erneutem Versand die Zustellung prüfen.")
        }
    }
}
