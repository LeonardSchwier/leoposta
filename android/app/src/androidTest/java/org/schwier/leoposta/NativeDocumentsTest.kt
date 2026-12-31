package org.schwier.leoposta

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class NativeDocumentsTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun openAndCreateDocuments() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated DocumentsUI runner", args.containsKey("documentRun"))
        val dav = DeviceDav(compose, "document")
        val run = dav.run
        val kind = DavKind.valueOf(requireNotNull(args.getString("documentKind")))
        require(kind == DavKind.Contact || kind == DavKind.Event)
        val card = kind == DavKind.Contact
        val format = if (card) "VCF" else "ICS"
        val collection = if (card) "contacts" else "events"
        val mime = if (card) "text/vcard" else "text/calendar"
        val account = Account("documents-$run@example.test", "pass", "localhost", "localhost", 1, 1)
        val login = DavLogin("https://localhost:19993/documents-$run/$collection/", "documents-$run", "pass")
        val resolver = dav.context.contentResolver
        val source = "Leoposta-$run-in." + format.lowercase()
        val destination = "Leoposta-$run-out." + format.lowercase()
        val expected = fixture(card, "selected-$run", "Ausgewählt")
        dav.device.checkEmulator()
        check(Vault.accounts(dav.context).isEmpty())
        val inserted = insertSource(resolver, source, mime, expected)
        var created: Uri? = null
        try {
            dav.launch(account, login, kind) { activity ->
                val files = compose.runOnIdle { ViewModelProvider(activity)[DavFileSession::class.java] }
                val documents = SystemDocuments(compose, dav.ui)
                val remote = dav.client.files(login, kind)
                fun awaitPicker() {
                    compose.waitUntil(180_000) {
                        dav.ui.rootInActiveWindow?.packageName?.toString() == "com.android.documentsui" &&
                            compose.runOnUiThread {
                                activity.lifecycle.currentState == Lifecycle.State.CREATED && files.access == null
                            }
                    }
                }
                fun pending(writing: Boolean, name: String): Uri {
                    dav.device.credentialWindow(dav.ui)
                    compose.waitUntil(120_000) { compose.runOnUiThread { files.selection != null } }
                    val result = compose.runOnUiThread {
                        check(files.access == null && !files.busy)
                        requireNotNull(files.selection)
                    }
                    check(result.writing == writing)
                    val value = Uri.parse(result.uri)
                    check(DocumentsContract.isDocumentUri(dav.context, value))
                    verifyName(resolver, value, name)
                    return value
                }
                dav.shown(hasContentDescription("Konten und Ordner")).performClick()
                dav.click("Kalender & Kontakte")
                if (!card) dav.click("Kalender")
                dav.click("$format-Datei")
                dav.click("$format importieren")
                awaitPicker()
                documents.select(source)
                pending(false, source)
                check(dav.client.list(login, kind).isEmpty())
                if (card) {
                    dav.device.cancelCredential(dav.ui)
                    check(compose.runOnUiThread { files.selection != null && files.access == null && !files.busy })
                    compose.onNodeWithText("Import prüfen").assertDoesNotExist()
                    check(dav.client.list(login, kind).isEmpty())
                    dav.marker("Import held after cancellation")
                    dav.click("Entsperren")
                }
                dav.device.confirmPin(dav.ui, dav.pin, kind.label + " austauschen")
                dav.shown(hasText("1 neu · 0 übersprungen · 0 abgelehnt"))
                check(dav.client.list(login, kind).isEmpty())
                check(compose.runOnUiThread { files.selection == null && files.access != null })
                dav.click("Auswahl importieren")
                dav.shown(hasText("1 importiert · 0 übersprungen · 0 abgelehnt"))
                val imported = dav.client.list(login, kind).single()
                if (card) check(imported.document.contactPhoto()?.dataUri() == inlinePhoto)
                dav.marker("Import required confirmation")

                dav.click("$format exportieren")
                awaitPicker()
                val later = DavFileCodec.parse(kind, fixture(card, "later-$run", "Nach der Auswahl"))
                check(remote.submit(remote.preview(later)).imported == 1)
                documents.create(if (card) "Kontakte.vcf" else "Kalender.ics", destination)
                val output = pending(true, destination)
                check(output != inserted)
                created = output
                check(requireNotNull(resolver.openInputStream(output)).use { it.read() } == -1)
                dav.marker("Locked export was empty")
                dav.device.confirmPin(dav.ui, dav.pin, kind.label + " austauschen")
                dav.shown(hasText("Export gespeichert."))
                val bytes = requireNotNull(resolver.openInputStream(output)).use(::readDavFile)
                val exported = DavFileCodec.parse(kind, bytes)
                check(exported.duplicates == 0 && exported.rejected == 0 && exported.records.size == 2)
                check(exported.records.map { it.uid }.toSet() == setOf("selected-$run", "later-$run"))
                if (card) check(exported.records.all {
                    DavDocument(it.text, kind).contactPhoto()?.dataUri() == inlinePhoto
                })
                val text = bytes.decodeToString(throwOnInvalidSequence = true)
                check(text.contains("Ausgewählt") && text.contains("Nach der Auswahl"))
                check(compose.runOnUiThread { files.selection == null && files.picker == null && !files.busy })
                check(requireNotNull(resolver.openInputStream(inserted)).use(::readDavFile).contentEquals(expected))
                dav.marker("Native export included late changes")
            }
        } finally {
            try {
                created?.let {
                    verifyName(resolver, it, destination)
                    check(DocumentsContract.deleteDocument(resolver, it))
                }
            } finally {
                check(resolver.delete(inserted, null, null) == 1)
            }
        }
        dav.marker("Temporary documents removed")
    }

    private fun verifyName(resolver: ContentResolver, uri: Uri, name: String) {
        requireNotNull(resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)).use { cursor ->
            check(cursor.count == 1 && cursor.moveToFirst() && cursor.getString(0) == name)
        }
    }

    private fun insertSource(resolver: ContentResolver, name: String, mime: String, bytes: ByteArray): Uri {
        val source = requireNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }))
        try {
            requireNotNull(resolver.openOutputStream(source, "wt")).use { it.write(bytes) }
            check(resolver.update(source, ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }, null, null) == 1)
            verifyName(resolver, source, name)
            return source
        } catch (e: Exception) {
            resolver.delete(source, null, null)
            throw e
        }
    }

    private val inlinePhoto = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPQt38AAAHvAU+2SW4YAAAAAElFTkSuQmCC"

    private fun fixture(card: Boolean, uid: String, title: String): ByteArray = if (card) {
        "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:$uid\r\nFN:$title\r\nEMAIL:system@example.test\r\nPHOTO:$inlinePhoto\r\nEND:VCARD\r\n".toByteArray()
    } else {
        ("BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:$uid\r\n" +
            "DTSTAMP:20261001T120000Z\r\nDTSTART;VALUE=DATE:20261015\r\nSUMMARY:$title\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n").toByteArray()
    }
}
