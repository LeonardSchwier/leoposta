package org.schwier.leoposta

import android.app.Activity
import android.app.Instrumentation
import android.content.ContentResolver
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.provider.MediaStore
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityOptionsCompat
import androidx.test.platform.app.InstrumentationRegistry
import java.security.KeyStore
import java.security.cert.CertificateFactory
import java.util.Base64
import java.util.concurrent.atomic.AtomicReference
import javax.net.ssl.SSLContext
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.X509TrustManager
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class DavFileTest {
    @get:Rule val compose = deviceComposeRule()

    @Test fun returnsToUiAfterBackgroundWork() {
        val entered = CompletableDeferred<Unit>()
        val release = CompletableDeferred<Unit>()
        val resumed = AtomicReference<Thread>()
        val scroll = ScrollState(0)
        compose.setContent {
            Spacer(Modifier.testTag("thread-scroll").height(80.dp).verticalScroll(scroll).height(240.dp))
            LaunchedEffect(Unit) {
                withContext(Dispatchers.IO) {
                    entered.complete(Unit)
                    release.await()
                }
                resumed.set(Thread.currentThread())
            }
        }
        compose.waitUntil(60_000) { entered.isCompleted }
        compose.waitForIdle()
        release.complete(Unit)
        compose.waitUntil(60_000) { resumed.get() != null }
        check(resumed.get() === Looper.getMainLooper().thread) {
            "Compose resumed on " + resumed.get().name + " after background work"
        }
        compose.onNodeWithTag("thread-scroll").performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 20f) }
        compose.runOnIdle { check(scroll.value > 0) { "Scroll still queued after idle" } }
        InstrumentationRegistry.getArguments().getString("davRun")?.let { run ->
            require(run.matches(Regex("[a-f0-9]{16}")))
            InstrumentationRegistry.getInstrumentation().sendStatus(0, Bundle().apply {
                putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nDAV UI thread verified $run\n")
            })
        }
    }

    @Test fun importAndExport() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated DAV device runner", args.containsKey("davRun"))
        val run = requireNotNull(args.getString("davRun"))
        require(run.matches(Regex("[a-f0-9]{16}")))
        val kind = DavKind.valueOf(requireNotNull(args.getString("davKind")))
        require(kind == DavKind.Contact || kind == DavKind.Event)
        val card = kind == DavKind.Contact
        val format = if (card) "VCF" else "ICS"
        val folder = if (card) "contacts" else "events"
        val mime = if (card) "text/vcard" else "text/calendar"
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val resolver = context.contentResolver
        check(Build.VERSION.SDK_INT == 29 && Build.HARDWARE in setOf("ranchu", "goldfish"))
        check(Vault.accounts(context).isEmpty() && !Vault.monitoring(context))
        val account = Account("files-$run@example.test", "pass", "localhost", "localhost")
        val login = DavLogin("https://localhost:19995/files-$run/$folder/", "files-$run", "pass")
        val trust = testTrust(requireNotNull(args.getString("davCert")))
        val tls = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
        val send = { request: Request ->
            Dav.execute(login, request.newBuilder(), OkHttpClient.Builder().sslSocketFactory(tls.socketFactory, trust))
        }
        val remote = DavFileRemote(login, kind, send)
        val made = mutableListOf<Uri>()
        try {
            Vault.replace(context, listOf(account))
            Dav.save(context, account, kind, login)
            val source = document(resolver, "Source-$run." + format.lowercase(), mime).also { made.add(it) }
            val dest = document(resolver, "Export-$run." + format.lowercase(), mime).also { made.add(it) }
            requireNotNull(resolver.openOutputStream(source, "wt")).use { it.write(fixture(run, card).toByteArray()) }
            val chooser = DocumentResults(context, source, dest, mime)
            val files = DavFileSession()
            compose.setContent {
                MaterialTheme {
                    CompositionLocalProvider(LocalActivityResultRegistryOwner provides chooser) {
                        DavFilePickers(files)
                        val target = files.target
                        if (target == null) DavFileButton(account, kind, login, files, true)
                        else DavFileScreen(account, target, files, { files.close(target) }) { _, _ -> remote }
                    }
                }
            }
            click("$format-Datei")
            click("$format importieren")
            answer(chooser, files)
            shown("Dateiauswahl abgebrochen.")
            click("$format importieren")
            answer(chooser, files)
            shown("2 neu · 1 übersprungen · 0 abgelehnt")
            check(remote.preview(DavFileCodec.parse(kind, fixture(run, card).toByteArray())).count == 2)
            click("Auswahl importieren")
            shown("2 importiert · 1 übersprungen · 0 abgelehnt")
            click("$format importieren")
            answer(chooser, files)
            shown("0 neu · 3 übersprungen · 0 abgelehnt")
            compose.onNodeWithText("Auswahl importieren").assertIsNotEnabled()
            click("Auswahl verwerfen")
            val fresh = if (card) "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:later\r\nFN:Later\r\nEND:VCARD\r\n"
                else "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\nBEGIN:VEVENT\r\nUID:later\r\n" +
                    "DTSTAMP:20261001T120000Z\r\nDTSTART;VALUE=DATE:19990310\r\nSUMMARY:Later\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
            send(Request.Builder().url(login.url + "later." + format.lowercase()).header("If-None-Match", "*")
                .put(fresh.toRequestBody(mime.toMediaType())).build())
            click("$format exportieren")
            answer(chooser, files)
            shown("Export gespeichert.")
            check(chooser.opens == 3 && chooser.creates == 1)
            val exported = requireNotNull(resolver.openInputStream(dest)).use { readDavFile(it) }
            val text = exported.decodeToString(throwOnInvalidSequence = true)
            check("Original" in text && "Replacement" !in text && "Test Grün" in text)
            check(DavFileCodec.parse(kind, exported).records.map { it.uid }.toSet() ==
                setOf("existing", "first-$run", "second-$run", "later"))
            click("Zurück")
            shown("$format-Datei")
            compose.runOnIdle { check(files.target == null && files.available && !chooser.waiting) }
            inst.sendStatus(0, Bundle().apply {
                putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nDAV files verified $run\n")
            })
        } finally {
            try {
                for (file in made) check(resolver.delete(file, null, null) == 1)
            } finally {
                if (Vault.accounts(context).singleOrNull() == account) {
                    Dav.remove(context, account, kind)
                    Vault.replace(context, emptyList())
                }
            }
        }
    }

    private fun answer(chooser: DocumentResults, files: DavFileSession) {
        compose.waitUntil(180_000) { compose.runOnUiThread { chooser.waiting } }
        compose.runOnIdle {
            check(files.picker?.launched == true && files.selection == null && !files.available)
            chooser.deliver()
        }
        compose.waitForIdle()
    }

    private fun shown(text: String) {
        compose.waitUntil(180_000) {
            compose.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty()
        }
    }

    private fun click(text: String) {
        compose.waitUntil(180_000) {
            compose.onAllNodes(hasText(text) and isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
        val button = compose.onNodeWithText(text)
        if (!button.isDisplayed()) button.performScrollTo()
        button.assertIsEnabled().performClick()
    }

    private fun document(resolver: ContentResolver, name: String, mime: String): Uri =
        requireNotNull(resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, ContentValues().apply {
            put(MediaStore.MediaColumns.DISPLAY_NAME, name)
            put(MediaStore.MediaColumns.MIME_TYPE, mime)
        }))

    private fun fixture(run: String, card: Boolean): String {
        val entries = listOf("existing" to "Replacement", "first-$run" to "Test Grün", "second-$run" to "Second")
        if (card) return entries.joinToString("") { (uid, name) ->
            "BEGIN:VCARD\r\nVERSION:4.0\r\nUID:$uid\r\nFN:$name\r\nEMAIL:fixture@example.test\r\nEND:VCARD\r\n"
        }
        return entries.joinToString("", prefix = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Test//EN\r\n",
            postfix = "END:VCALENDAR\r\n") { (uid, name) ->
            "BEGIN:VEVENT\r\nUID:$uid\r\nDTSTAMP:20261001T120000Z\r\nDTSTART;VALUE=DATE:20261015\r\nSUMMARY:$name\r\nEND:VEVENT\r\n"
        }
    }

    private fun testTrust(encoded: String): X509TrustManager {
        val cert = CertificateFactory.getInstance("X.509").generateCertificate(Base64.getUrlDecoder().decode(encoded).inputStream())
        val store = KeyStore.getInstance(KeyStore.getDefaultType()).apply {
            load(null)
            setCertificateEntry("localhost", cert)
        }
        val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm()).apply { init(store) }
        return factory.trustManagers.filterIsInstance<X509TrustManager>().single()
    }
}

private class DocumentResults(context: Context, source: Uri, destination: Uri, mime: String) : ActivityResultRegistryOwner {
    var opens = 0
    var creates = 0
    private var pending: (() -> Unit)? = null
    val waiting get() = pending != null

    fun deliver() {
        val result = checkNotNull(pending)
        pending = null
        result()
    }

    override val activityResultRegistry = object : ActivityResultRegistry() {
        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I,
                                     options: ActivityOptionsCompat?) {
            val intent = contract.createIntent(context, input)
            check(!waiting)
            val uri = when (intent.action) {
                Intent.ACTION_OPEN_DOCUMENT -> {
                    if (++opens == 1) null else source
                }
                Intent.ACTION_CREATE_DOCUMENT -> {
                    check(intent.type == mime)
                    creates++
                    destination
                }
                else -> error("Unexpected document operation")
            }
            pending = {
                val code = if (uri == null) Activity.RESULT_CANCELED else Activity.RESULT_OK
                check(dispatchResult(requestCode, code, uri?.let { Intent().setData(it) }))
            }
        }
    }
}
