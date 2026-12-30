package org.schwier.leoposta

import androidx.compose.runtime.*
import androidx.lifecycle.ViewModel
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import java.net.URI

internal enum class ContactPhase { Idle, Picking, Picked, Reading, Saving, Verify }

internal class ContactDraft(
    val target: DavFileTarget, val original: DavResource?, defaults: Map<String, String>
) {
    var phase by mutableStateOf(ContactPhase.Idle)
    val editable get() = phase == ContactPhase.Idle
    var feedback by mutableStateOf("")
    var photo by mutableStateOf<ContactPhotoEdit>(ContactPhotoEdit.Keep)
        private set
    val fields = mutableStateMapOf<String, String>()
    private val hidden = mutableStateListOf<String>()

    init {
        val doc = original?.document
        require(doc == null || doc.kind == DavKind.Contact && doc.writable)
        for (name in DavKind.Contact.fields.keys) {
            val values = doc?.values(name).orEmpty()
            fields[name] = values.firstOrNull() ?: defaults[name].orEmpty()
            if (name == "TEL" || name == "EMAIL") {
                for (i in 1 until minOf(33, values.size)) fields["$name#$i"] = values[i]
            }
        }
    }

    private fun slots(name: String): List<String> {
        require(name == "TEL" || name == "EMAIL")
        return listOf(name) + (1..32).map { "$name#$it" }.filter { it in fields }
    }

    fun rows(name: String) = slots(name).filterNot { it in hidden }

    fun addRow(name: String) {
        if (!editable) return
        val all = slots(name)
        if (all.size < 33) fields["$name#${all.size}"] = ""
        else all.firstOrNull { it in hidden }?.let { hidden.remove(it) }
    }

    fun removeRow(slot: String) {
        if (!editable) return
        val rows = rows(slot.substringBefore('#'))
        if (slot !in rows) return
        fields[slot] = ""
        if (rows.size > 1) hidden.add(slot)
    }

    fun removePhoto() {
        if (editable) photo = ContactPhotoEdit.Remove
    }

    fun replacePhoto(image: ContactPhoto) {
        if (phase == ContactPhase.Reading) photo = ContactPhotoEdit.Replace(image)
    }
}

internal class PhotoTicket(val owner: ContactDraft) {
    var launched = false
}

internal class ContactAccess

internal class ContactEditSession : ViewModel() {
    var access by mutableStateOf<ContactAccess?>(null)
        private set

    fun unlocked() { access = ContactAccess() }

    fun lock() {
        access = null
        current?.let { finishImage(it, null) }
    }

    var current by mutableStateOf<ContactDraft?>(null)
        private set
    var picker by mutableStateOf<PhotoTicket?>(null)
        private set
    private var selection: String? = null

    fun open(a: Account, login: DavLogin, original: DavResource?, defaults: Map<String, String>): ContactDraft {
        check(current == null)
        val target = DavFileTarget(a, DavKind.Contact, login)
        return ContactDraft(target, original, defaults).also { current = it }
    }

    fun matches(draft: ContactDraft, a: Account, login: DavLogin?): Boolean =
        current === draft && login != null && draft.target.matches(a, login)

    fun choose(draft: ContactDraft): PhotoTicket? {
        if (access == null || draft !== current || !draft.editable) return null
        draft.feedback = ""
        draft.phase = ContactPhase.Picking
        return PhotoTicket(draft).also { picker = it }
    }

    fun launch(ticket: PhotoTicket): Boolean {
        if (ticket !== picker || ticket.launched) return false
        ticket.launched = true
        return true
    }

    fun complete(ticket: PhotoTicket, uri: String?, failed: Boolean = false) {
        if (ticket !== picker || !ticket.launched || current !== ticket.owner) return
        picker = null
        val draft = ticket.owner
        val valid = uri != null && uri.length in 1..8192 && runCatching {
            val value = URI(uri)
            value.scheme == "content" && !value.rawAuthority.isNullOrBlank() && value.rawUserInfo == null
        }.getOrDefault(false)
        if (failed || !valid) {
            draft.phase = ContactPhase.Idle
            draft.feedback = when {
                failed -> "Fotoauswahl konnte nicht gestartet werden."
                uri == null -> "Fotoauswahl abgebrochen."
                else -> "Ungültiger Speicherort."
            }
        } else {
            selection = uri
            draft.phase = ContactPhase.Picked
        }
    }

    fun claim(draft: ContactDraft, a: Account, login: DavLogin?, grant: ContactAccess?): String? {
        if (grant == null || grant !== access || draft !== current || draft.phase != ContactPhase.Picked) return null
        if (!matches(draft, a, login)) {
            close(draft)
            return null
        }
        draft.phase = ContactPhase.Reading
        return selection.also { selection = null }
    }

    fun finishImage(draft: ContactDraft, image: ContactPhoto?): Boolean {
        if (draft !== current || draft.phase != ContactPhase.Reading) return false
        if (image != null) draft.replacePhoto(image)
        else draft.feedback = "Foto nicht übernommen. Bitte eine gültige PNG- oder JPEG-Datei bis 5 MiB auswählen."
        draft.phase = ContactPhase.Idle
        return true
    }

    fun submit(scope: CoroutineScope, draft: ContactDraft, a: Account, login: DavLogin?, action: suspend () -> Unit) {
        // A cancelled scope may never start this coroutine. Do not mark the draft busy until it runs.
        val grant = access ?: return
        scope.launch {
            if (grant === access && beginSave(draft, a, login)) action()
        }
    }

    fun beginSave(draft: ContactDraft, a: Account, login: DavLogin?): Boolean {
        if (access == null || draft !== current || !draft.editable) return false
        if (!matches(draft, a, login)) {
            close(draft)
            return false
        }
        draft.feedback = ""
        draft.phase = ContactPhase.Saving
        return true
    }

    fun saveFailed(draft: ContactDraft, message: String, retry: Boolean) {
        if (draft !== current || draft.phase != ContactPhase.Saving) return
        draft.feedback = message
        draft.phase = if (retry) ContactPhase.Idle else ContactPhase.Verify
    }

    fun saved(draft: ContactDraft): Boolean {
        if (draft !== current || draft.phase != ContactPhase.Saving) return false
        draft.phase = ContactPhase.Idle
        return close(draft)
    }

    fun close(draft: ContactDraft): Boolean {
        if (draft !== current || draft.phase == ContactPhase.Saving) return false
        selection = null
        picker = null
        current = null
        return true
    }
}
