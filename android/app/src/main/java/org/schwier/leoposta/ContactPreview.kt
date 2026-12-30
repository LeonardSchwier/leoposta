package org.schwier.leoposta

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun ContactPreview(
    doc: DavDocument?, edit: ContactPhotoEdit = ContactPhotoEdit.Keep, side: Dp = 64.dp,
    showUnavailable: Boolean = false
) {
    if (edit == ContactPhotoEdit.Remove || edit == ContactPhotoEdit.Keep && doc?.property("PHOTO").isNullOrEmpty()) return
    key(doc, edit) {
        var unavailable by remember { mutableStateOf(false) }
        val picture by produceState<ImageBitmap?>(null) {
            value = withContext(Dispatchers.IO) {
                try {
                    val photo = if (edit is ContactPhotoEdit.Replace) edit.photo else doc?.contactPhoto()
                    photo?.let { ContactImages.preview(it).asImageBitmap() }
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    null
                }
            }
            unavailable = value == null
        }
        picture?.let { Image(it, "Kontaktfoto", Modifier.size(side)) }
        if (showUnavailable && unavailable) Text("Keine Vorschau verfügbar. Das Bild bleibt erhalten.")
    }
}

private enum class PhotoAction { Pick, Remove }

@Composable
internal fun ContactPhotoControls(draft: ContactDraft, choose: () -> Unit) {
    val doc = draft.original?.document
    val count = remember(doc) { doc?.properties("PHOTO")?.count() ?: 0 }
    val hasPhoto = draft.photo is ContactPhotoEdit.Replace || draft.photo == ContactPhotoEdit.Keep && count > 0
    var pending by remember(draft) { mutableStateOf<PhotoAction?>(null) }

    fun apply(action: PhotoAction) {
        if (action == PhotoAction.Remove) draft.removePhoto() else choose()
    }

    fun request(action: PhotoAction) {
        if (count > 1 && draft.photo == ContactPhotoEdit.Keep) pending = action
        else apply(action)
    }

    ContactPreview(doc, draft.photo, 96.dp, showUnavailable = true)
    Row(verticalAlignment = Alignment.CenterVertically) {
        TextButton(enabled = draft.editable, onClick = { request(PhotoAction.Pick) }) { Text("Foto wählen") }
        if (hasPhoto) {
            TextButton(enabled = draft.editable, onClick = { request(PhotoAction.Remove) }) { Text("Foto entfernen") }
        }
    }
    pending?.let { action ->
        val remove = action == PhotoAction.Remove
        AlertDialog(onDismissRequest = { pending = null },
            title = { Text(if (remove) "Alle Fotos entfernen?" else "Alle Fotos ersetzen?") },
            text = { Text("Die Änderung betrifft alle $count Fotos dieses Kontakts und wird beim Speichern übernommen.") },
            confirmButton = {
                Button(onClick = { pending = null; apply(action) }) { Text(if (remove) "Alle entfernen" else "Foto wählen") }
            },
            dismissButton = { TextButton(onClick = { pending = null }) { Text("Abbrechen") } })
    }
}
