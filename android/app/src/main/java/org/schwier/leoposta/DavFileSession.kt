package org.schwier.leoposta

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.ViewModel
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.URI
import java.security.MessageDigest

internal class DavFileTarget(account: Account, val kind: DavKind, login: DavLogin) {
    private val scope = DavBinding(account, kind, login)

    init { require(kind != DavKind.Task) }

    fun matches(account: Account, login: DavLogin) = scope.matches(account, login)
}

internal class DavBinding(account: Account, private val kind: DavKind, login: DavLogin) {
    private val id = binding(account, login)

    fun matches(account: Account, login: DavLogin) = id.contentEquals(binding(account, login))

    fun sameCollection(other: DavBinding) = id.contentEquals(other.id)

    private fun binding(a: Account, dav: DavLogin): ByteArray {
        val fields = listOf(a.email, a.imap, a.imapPort.toString(), a.imapTls.toString(),
            kind.name, dav.url, dav.user)
        val value = fields.joinToString("") { it.length.toString() + ":" + it }
        return MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
    }
}

internal class DavFileTicket(val target: DavFileTarget, val writing: Boolean, val progress: DavFileProgress? = null) {
    var launched = false
}

internal class DavFileSelection(val writing: Boolean, val uri: String)

internal class DavAccess {
    @Volatile private var revoked = false

    fun revoke() { revoked = true }

    fun checkActive() {
        if (revoked) throw kotlinx.coroutines.CancellationException()
    }
}

internal class DavFileSession : ViewModel() {
    var access by mutableStateOf<DavAccess?>(null)
        private set

    fun unlocked() {
        if (access == null) access = DavAccess()
    }

    fun lock() {
        access?.revoke()
        access = null
        if (picker?.launched == false) picker = null
        target?.let(::interrupt)
    }

    var target by mutableStateOf<DavFileTarget?>(null)
        private set
    var picker by mutableStateOf<DavFileTicket?>(null)
        private set
    var selection by mutableStateOf<DavFileSelection?>(null)
        private set
    private var current by mutableStateOf<DavFileTicket?>(null)
    val busy get() = current != null
    val available get() = access != null && !busy && picker == null && selection == null
    var feedback by mutableStateOf("")
        private set

    fun open(account: Account, kind: DavKind, login: DavLogin): DavFileTarget {
        check(target == null)
        return DavFileTarget(account, kind, login).also { target = it }
    }

    fun select(owner: DavFileTarget, writing: Boolean): DavFileTicket? {
        if (target !== owner || !available) return null
        feedback = ""
        return DavFileTicket(owner, writing).also { picker = it }
    }

    fun launch(ticket: DavFileTicket): Boolean {
        if (access == null || picker !== ticket || ticket.launched) return false
        ticket.launched = true
        return true
    }

    fun complete(ticket: DavFileTicket, uri: String?, failed: Boolean = false) {
        if (picker !== ticket || !ticket.launched) return
        picker = null
        val valid = uri != null && uri.length in 1..8192 && runCatching {
            val parsed = URI(uri)
            parsed.scheme == "content" && !parsed.rawAuthority.isNullOrBlank() && parsed.rawUserInfo == null
        }.getOrDefault(false)
        when {
            failed -> feedback = "Dateiauswahl konnte nicht gestartet werden."
            uri == null -> feedback = "Dateiauswahl abgebrochen."
            !valid -> feedback = "Ungültiger Speicherort."
            else -> selection = DavFileSelection(ticket.writing, uri)
        }
    }

    fun claim(owner: DavFileTarget, account: Account, login: DavLogin, grant: DavAccess?): DavFileSelection? {
        if (target !== owner || grant == null || grant !== access) return null
        val result = selection ?: return null
        selection = null
        if (!owner.matches(account, login)) {
            feedback = "Das Konto oder die Sammlung hat sich geändert. Vorgang abgebrochen."
            return null
        }
        return result
    }

    fun begin(owner: DavFileTarget, writing: Boolean, progress: DavFileProgress? = null): DavFileTicket? {
        if (target !== owner || !available) return null
        feedback = ""
        return DavFileTicket(owner, writing, progress).also { current = it }
    }

    fun finish(ticket: DavFileTicket, message: String): Boolean {
        if (current !== ticket) return false
        current = null
        feedback = message
        return true
    }

    fun interrupt(owner: DavFileTarget) {
        if (target !== owner) return
        val ticket = current ?: return
        val counts = ticket.progress?.result(true)?.counts()?.plus(". ").orEmpty()
        finish(ticket, if (ticket.writing) counts + "Unterbrochen. Änderungen können bereits gespeichert sein. Bitte prüfen."
            else "Vorgang unterbrochen. Bitte erneut starten.")
    }

    fun close(owner: DavFileTarget) {
        if (target !== owner) return
        current = null
        picker = null
        selection = null
        feedback = ""
        target = null
    }
}

internal fun readDavFile(input: InputStream): ByteArray {
    val bytes = ByteArrayOutputStream()
    val buffer = ByteArray(8192)
    while (true) {
        val size = input.read(buffer)
        if (size == -1) return bytes.toByteArray()
        require(size > 0 && size <= DavFileCodec.MAX_BYTES - bytes.size())
        bytes.write(buffer, 0, size)
    }
}
