package org.schwier.leoposta

import android.content.Context
import com.sun.mail.smtp.SMTPTransport
import java.util.concurrent.CancellationException
import javax.mail.Folder
import javax.mail.Session

internal fun accountStatus(
    context: Context, a: Account, client: DavClient, checkActive: () -> Unit
): List<String> = buildList {
    fun currentAccount() {
        checkActive()
        Vault.checkStatus(context, a)
        checkActive()
    }
    fun local(label: String, read: () -> String?) {
        checkActive()
        try {
            read()?.let { add(it) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            add("$label · nicht lesbar. Lokale Daten prüfen.")
        }
        checkActive()
    }
    currentAccount()
    local("Offline lesen") { mailStatus(Offline(context).copies(a).index()) }
    local("Ausstehende Änderungen") { OfflineFlags(context).status(a) }
    local("Geplanter Versand") { Outbox.status(context, a, checkActive) }
    add(accountCheck(StatusService.Incoming, ::currentAccount) {
        connectedStatus(checkActive, { Mail.connect(a) }) { store ->
            val box = store.getFolder("INBOX")
            checkActive()
            box.open(Folder.READ_ONLY)
            try {
                checkActive()
                check(box.messageCount >= 0)
            } finally {
                box.close(false)
            }
        }
    })
    add(accountCheck(StatusService.Outgoing, ::currentAccount) {
        Session.getInstance(Mail.settings(a.outgoingProtocol)).getTransport(a.outgoingProtocol).use {
            checkActive()
            it.connect(a.smtp, a.smtpPort, a.email, a.password)
            checkActive()
            verifySmtpLogin((it as SMTPTransport)::supportsExtension)
        }
    })
    val bindings = mutableMapOf<DavKind, DavLogin?>()
    for (kind in DavKind.entries) {
        checkActive()
        val login = try {
            Dav.statusLogin(context, a, kind)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            add("${kind.label} · Einstellungen nicht lesbar.")
            continue
        }
        bindings[kind] = login
        if (login == null) {
            add("${kind.label} · nicht eingerichtet")
            continue
        }
        local("${kind.label} offline") {
            val copy = OfflineDavStore(context, a, kind, login, checkActive).status()
            copy?.let { davStatus(kind, it.changes.map { change -> change.mark }) }
        }
        add(accountCheck(StatusService.forKind(kind), {
            checkActive()
            check(Dav.statusLogin(context, a, kind) == login)
            checkActive()
        }) {
            client.list(login, kind)
        })
    }
    local("Überwachung") {
        when {
            !Vault.monitoring(context) -> null
            !context.allowedMail() -> "Benachrichtigungen · Berechtigung fehlt."
            MonitorPlan.paused(context, a) -> "Überwachung · Anmeldung fehlgeschlagen."
            else -> "Überwachung aktiviert"
        }
    }
    for ((kind, original) in bindings) {
        checkActive()
        check(Dav.statusLogin(context, a, kind) == original)
    }
    currentAccount()
}
