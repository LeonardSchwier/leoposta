package org.schwier.leoposta

import android.content.ContentResolver
import android.content.ContentValues
import android.net.Uri
import android.provider.MediaStore
import android.provider.OpenableColumns
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class ContactFieldsTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun contactPhotosAndVersionChecks() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated CardDAV runner", args.containsKey("contactRun"))
        val dav = DeviceDav(compose, "contact")
        val run = dav.run
        val resolver = dav.context.contentResolver
        val account = Account("people-$run@example.test", "pass", "localhost", "localhost", 1, 1)
        val login = DavLogin("https://localhost:19999/people-$run/contacts/", "people-$run", "pass")
        val book = dav.client
        val filename = "Leoposta-$run.png"
        var picture: Uri? = null
        try {
            dav.launch(account, login, DavKind.Contact) { activity ->
                compose.onNodeWithContentDescription("Konten und Ordner").performClick()
                click("Kalender & Kontakte")
                editExisting()
                shown(hasContentDescription("Kontaktfoto"))
                fill("Organisation", "Edited organisation")
                click("Speichern")
                waitForBook()
                val preserved = book.list(login).single()
                check(preserved.document.field("ORG") == "Edited organisation")
                check(preserved.document.contactPhoto()?.mime == "image/png")
                dav.marker("Photo survived editing")

                editExisting()
                click("Foto entfernen")
                shown(hasContentDescription("E-Mail 1 entfernen")).performClick()
                click("Speichern")
                waitForBook()
                val updated = book.list(login).single()
                check(updated.document.values("EMAIL") == listOf("two@example.test"))
                check(updated.document.property("PHOTO").isEmpty())
                editExisting()
                book.save(login, updated, mapOf("NOTE" to "Server version"), ContactPhotoEdit.Keep)
                fill("Notizen", "Outdated editor")
                click("Speichern")
                shown(hasText("Andernorts geändert.", substring = true))
                compose.onNodeWithText("Speichern").assertIsNotEnabled()
                click("Schließen")
                waitForBook()
                check(book.list(login).single().document.field("NOTE") == "Server version")
                dav.marker("Contact conflict kept server copy")

                picture = storePicture(resolver, filename)
                click("Neu")
                fill("Name", "Selected photo")
                fill("E-Mail 1", "one@example.test")
                click("+ E-Mail")
                fill("E-Mail 2", "two@example.test")
                fill("Telefon 1", "111")
                click("+ Telefon")
                fill("Telefon 2", "222")
                fill("Geburtstag", "2001-05-06")
                click("Foto wählen")
                compose.waitUntil(180_000) {
                    dav.ui.rootInActiveWindow?.packageName?.toString() == "com.android.documentsui" &&
                        compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED }
                }
                SystemDocuments(compose, dav.ui).select(filename)
                dav.device.confirmPin(dav.ui, dav.pin, "Neuer Kontakt")
                shown(hasContentDescription("Kontaktfoto"))
                shown(hasText("Selected photo"))
                click("Speichern")
                waitForBook()
                val rows = book.list(login)
                check(rows.size == 2)
                val fresh = rows.single { it.document.field("FN") == "Selected photo" }.document
                check(fresh.field("BDAY") == "2001-05-06")
                val image = requireNotNull(fresh.contactPhoto())
                check(image.mime == "image/jpeg")
                val bitmap = ContactImages.preview(image)
                check(bitmap.width == 256 && bitmap.height == 128)
                bitmap.recycle()
                dav.marker("Picked and confirmed contact photo")
            }
        } finally {
            picture?.let { check(resolver.delete(it, null, null) == 1) }
        }
    }

    private fun storePicture(resolver: ContentResolver, filename: String): Uri {
        val uri = requireNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
            put(MediaStore.MediaColumns.MIME_TYPE, "image/png")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }))
        try {
            requireNotNull(resolver.openOutputStream(uri)).use { it.write(fixturePicture(640, 320)) }
            check(resolver.update(uri, ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }, null, null) == 1)
            requireNotNull(resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)).use {
                check(it.count == 1 && it.moveToFirst() && it.getString(0) == filename)
            }
            return uri
        } catch (failure: Exception) {
            resolver.delete(uri, null, null)
            throw failure
        }
    }

    private fun editExisting() {
        waitForBook()
        val edit = hasContentDescription("Erika Muster bearbeiten")
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(edit)
        shown(edit).performClick()
        shown(hasText("Kontakt bearbeiten"))
    }

    private fun waitForBook() {
        val available = hasText("Neu") and isEnabled()
        compose.waitUntil(180_000) {
            compose.onAllNodes(available).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
    }

    private fun shown(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil(120_000) {
            compose.onAllNodes(matcher).fetchSemanticsNodes(atLeastOneRootRequired = false).size == 1
        }
        val node = compose.onNode(matcher)
        if (!node.isDisplayed()) node.performScrollTo()
        return node.assertIsDisplayed()
    }

    private fun click(label: String) = shown(hasText(label) and hasClickAction() and isEnabled()).performClick()

    private fun fill(label: String, value: String) {
        shown(hasText(label) and hasSetTextAction()).performTextReplacement(value)
    }
}
