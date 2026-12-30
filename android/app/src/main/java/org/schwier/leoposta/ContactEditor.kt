package org.schwier.leoposta

import android.content.Context
import android.net.Uri
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Close
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import javax.mail.internet.AddressException

internal class ContactBook(private val http: () -> OkHttpClient.Builder = { OkHttpClient.Builder() }) : ViewModel() {
    fun list(login: DavLogin) = Dav.fetch(login, DavKind.Contact, http())

    fun save(login: DavLogin, original: DavResource?, fields: Map<String, String>, photo: ContactPhotoEdit) =
        Dav.put(login, DavKind.Contact, original, fields, photo, http())
}

// Stay registered while the activity is locked. Reading the selected URI requires an unlocked editor.
@Composable
internal fun ContactPhotoPicker(edits: ContactEditSession) {
    val ticket = edits.picker ?: return
    key(ticket) {
        val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {
            edits.complete(ticket, it?.toString())
        }
        LaunchedEffect(ticket) {
            if (edits.launch(ticket)) {
                try {
                    picker.launch(arrayOf("image/jpeg", "image/png"))
                } catch (_: RuntimeException) {
                    edits.complete(ticket, null, failed = true)
                }
            }
        }
    }
}

private suspend fun activeBook(c: Context, a: Account): DavLogin? = withContext(Dispatchers.IO) {
    try {
        if (a in Vault.accounts(c)) Dav.load(c, a, DavKind.Contact) else null
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
}

private const val VERIFY_SAVE = "Speichern unbestätigt. Bitte den Kontakt auf dem Server prüfen."
private const val INVALID_CONTACT = "Name, E-Mail, Geburtstag und Größe des Kontakts prüfen."

@Composable
internal fun ContactEditor(account: Account, draft: ContactDraft, edits: ContactEditSession) {
    val access = edits.access ?: return
    val app = LocalContext.current.applicationContext
    val book = viewModel<ContactBook>()
    val scope = rememberCoroutineScope()
    var checked by remember(access, account, draft) { mutableStateOf<DavLogin?>(null) }

    fun unavailable() {
        if (edits.close(draft)) Toast.makeText(app, "Adressbuch nicht mehr verfügbar.", Toast.LENGTH_LONG).show()
    }

    BackHandler { edits.close(draft) }
    LaunchedEffect(access, account, draft) {
        val login = activeBook(app, account)
        if (access !== edits.access) return@LaunchedEffect
        if (!edits.matches(draft, account, login)) {
            unavailable()
            return@LaunchedEffect
        }
        checked = login
        snapshotFlow { draft.phase }.collect { phase ->
            if (phase != ContactPhase.Picked) return@collect
            val current = activeBook(app, account)
            val selected = edits.claim(draft, account, current, access) ?: return@collect
            try {
                val image = withContext(Dispatchers.IO) {
                    app.contentResolver.openInputStream(Uri.parse(selected))?.use(ContactImages::read)
                }
                val latest = activeBook(app, account)
                if (access !== edits.access) return@collect
                if (edits.matches(draft, account, latest)) edits.finishImage(draft, image)
                else unavailable()
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (access === edits.access) edits.finishImage(draft, null)
            } finally {
                // Leaving mid-read must not leave the editor permanently busy.
                if (access === edits.access && draft.phase == ContactPhase.Reading) edits.finishImage(draft, null)
            }
        }
    }
    if (checked == null) {
        Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
        return
    }
    fun save() {
        if (access !== edits.access) return
        val fields = draft.fields.toMap()
        val photo = draft.photo
        edits.submit(scope, draft, account, checked) {
            try {
                val login = activeBook(app, account)
                if (access !== edits.access) {
                    edits.saveFailed(draft, "Speichern abgebrochen. Bitte erneut versuchen.", retry = true)
                    return@submit
                }
                if (login == null || !edits.matches(draft, account, login)) {
                    edits.saveFailed(draft, VERIFY_SAVE, retry = false)
                    unavailable()
                    return@submit
                }
                withContext(Dispatchers.IO) { book.save(login, draft.original, fields, photo) }
                edits.saved(draft)
            } catch (e: CancellationException) {
                edits.saveFailed(draft, VERIFY_SAVE, retry = false)
                throw e
            } catch (_: DavConflict) {
                edits.saveFailed(draft, "Andernorts geändert. Kontakt schließen und neu öffnen.", retry = false)
            } catch (_: AddressException) {
                edits.saveFailed(draft, "Bitte die E-Mail-Adresse prüfen.", retry = true)
            } catch (_: IllegalArgumentException) {
                edits.saveFailed(draft, INVALID_CONTACT, retry = true)
            } catch (_: Exception) {
                edits.saveFailed(draft, VERIFY_SAVE, retry = false)
            }
        }
    }
    Column(Modifier.fillMaxSize().safeDrawingPadding().imePadding().padding(horizontal = 16.dp)) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
            TextButton(enabled = draft.phase != ContactPhase.Saving, onClick = { edits.close(draft) }) {
                Text(if (draft.phase == ContactPhase.Verify) "Schließen" else "Abbrechen")
            }
            Button(enabled = draft.editable, onClick = ::save) { Text("Speichern") }
        }
        if (draft.phase == ContactPhase.Reading || draft.phase == ContactPhase.Saving) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
        }
        if (draft.feedback.isNotBlank()) Text(draft.feedback, color = MaterialTheme.colorScheme.error)
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(if (draft.original == null) "Neuer Kontakt" else "Kontakt bearbeiten",
                style = MaterialTheme.typography.headlineSmall)
            ContactPhotoControls(draft) { edits.choose(draft) }
            DavKind.Contact.fields.forEach { (name, label) ->
                if (name == "EMAIL" || name == "TEL") {
                    ContactRows(draft, name, label)
                } else {
                    OutlinedTextField(draft.fields[name].orEmpty(), {
                        if (draft.editable) draft.fields[name] = it
                    }, Modifier.fillMaxWidth(), singleLine = name != "NOTE", enabled = draft.editable,
                        label = { Text(label) }, placeholder = { if (name == "BDAY") Text("JJJJ-MM-TT") })
                }
            }
        }
    }
}

@Composable
private fun ContactRows(draft: ContactDraft, name: String, label: String) {
    val rows = draft.rows(name)
    val keyboard = if (name == "EMAIL") KeyboardType.Email else KeyboardType.Phone
    rows.forEachIndexed { index, slot ->
        key(slot) {
            val title = "$label " + (index + 1)
            OutlinedTextField(draft.fields[slot].orEmpty(), {
                if (draft.editable) draft.fields[slot] = it
            }, Modifier.fillMaxWidth(), singleLine = true, enabled = draft.editable,
                keyboardOptions = KeyboardOptions(keyboardType = keyboard), label = { Text(title) },
                trailingIcon = {
                    IconButton(enabled = draft.editable, onClick = { draft.removeRow(slot) }) {
                        Icon(Icons.Default.Close, "$title entfernen")
                    }
                })
        }
    }
    TextButton(enabled = draft.editable && rows.size < 33, onClick = { draft.addRow(name) }) {
        Text("+ $label")
    }
    if (remember(draft, name) { (draft.original?.document?.values(name)?.size ?: 0) > 33 }) {
        Text("Weitere Einträge bleiben unverändert.")
    }
}
