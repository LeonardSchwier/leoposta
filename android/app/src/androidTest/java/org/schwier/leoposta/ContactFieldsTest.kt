package org.schwier.leoposta

import android.app.Instrumentation
import android.app.UiAutomation
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.MediaStore
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import javax.net.ssl.SSLContext
import okhttp3.OkHttpClient
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class ContactFieldsTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun contactPhotosAndVersionChecks() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated CardDAV runner", args.containsKey("contactRun"))
        val run = requireNotNull(args.getString("contactRun"))
        val pin = requireNotNull(args.getString("contactPin"))
        require(run.matches(Regex("[a-f0-9]{16}")) && pin.matches(Regex("[0-9]{6}")))
        val inst = InstrumentationRegistry.getInstrumentation()
        val device = DeviceCredential(compose)
        device.checkEmulator()
        val c = inst.targetContext
        val resolver = c.contentResolver
        check(Vault.accounts(c).isEmpty())
        val account = Account("people-$run@example.test", "pass", "localhost", "localhost", 1, 1)
        val login = DavLogin("https://localhost:19999/people-$run/contacts/", "people-$run", "pass")
        val trust = device.loopbackTrust(requireNotNull(args.getString("contactCert")))
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        val book = ContactBook { OkHttpClient.Builder().sslSocketFactory(tls.socketFactory, trust) }
        val filename = "Leoposta-$run.png"
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        var picture: Uri? = null
        try {
            Vault.replace(c, listOf(account))
            Dav.save(c, account, DavKind.Contact, login)
            val ui = inst.uiAutomation
            c.startActivity(Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            device.confirmPin(ui, pin, account.email)
            val activity = monitor.lastActivity as MainActivity
            compose.runOnIdle {
                val factory = object : ViewModelProvider.Factory {
                    override fun <T : ViewModel> create(modelClass: Class<T>): T {
                        check(modelClass == ContactBook::class.java)
                        return requireNotNull(modelClass.cast(book))
                    }
                }
                check(ViewModelProvider(activity, factory)[ContactBook::class.java] === book)
            }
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
            marker(inst, "Photo survived editing $run")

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
            marker(inst, "Contact conflict kept server copy $run")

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
                ui.rootInActiveWindow?.packageName?.toString() == "com.android.documentsui" &&
                    compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED }
            }
            selectOwnPicture(ui, filename)
            device.confirmPin(ui, pin, "Neuer Kontakt")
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
            check(Vault.accounts(c) == listOf(account) && Dav.load(c, account, DavKind.Contact) == login)
            marker(inst, "Picked and confirmed contact photo $run")
        } finally {
            inst.runOnMainSync { monitor.lastActivity?.finish() }
            inst.removeMonitor(monitor)
            try {
                picture?.let { check(resolver.delete(it, null, null) == 1) }
            } finally {
                if (Vault.accounts(c) == listOf(account)) {
                    Dav.remove(c, account, DavKind.Contact)
                    Offline(c).remove(account)
                    OfflineFlags(c).remove(account)
                    Vault.replace(c, emptyList())
                }
            }
        }
    }

    private fun storePicture(resolver: ContentResolver, filename: String): Uri {
        val uri = requireNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, filename)
            put(MediaStore.MediaColumns.MIME_TYPE, "image/png")
            put(MediaStore.MediaColumns.IS_PENDING, 1)
        }))
        try {
            requireNotNull(resolver.openOutputStream(uri)).use { it.write(fixturePicture(640, 320)) }
            check(resolver.update(uri, ContentValues().apply {
                put(MediaStore.MediaColumns.IS_PENDING, 0)
            }, null, null) == 1)
            return uri
        } catch (failure: Exception) {
            resolver.delete(uri, null, null)
            throw failure
        }
    }

    private fun selectOwnPicture(ui: UiAutomation, filename: String) {
        compose.waitUntil(120_000) {
            val root = ui.rootInActiveWindow ?: return@waitUntil false
            if (root.packageName?.toString() != "com.android.documentsui") return@waitUntil false
            val matches = root.findAccessibilityNodeInfosByText(filename)
                .filter { it.text?.toString() == filename || it.contentDescription?.toString() == filename }
            val label = matches.singleOrNull() ?: return@waitUntil false
            val item = generateSequence(label) { it.parent }.firstOrNull { it.isClickable && it.isEnabled && it.isVisibleToUser }
                ?: return@waitUntil false
            item.performAction(AccessibilityNodeInfo.ACTION_CLICK)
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

    private fun marker(inst: Instrumentation, value: String) {
        inst.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$value\n")
        })
    }
}
