package org.schwier.leoposta

import android.content.Intent
import android.net.Uri
import android.provider.DocumentsContract
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Base64
import javax.net.ssl.SSLContext
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.pgpainless.PGPainless

class PublicImportDeviceTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun rejectedPublicFilesPreserveEncryptedStorage() {
        exercise(editor = false)
    }

    @Test fun rejectedPublicFilePreservesTheKeyAfterUnlockingTheEditor() {
        exercise(editor = true)
    }

    private fun exercise(editor: Boolean) {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated public import runner", args.containsKey("publicImportRun"))
        val dav = DeviceDav(compose, "publicImport")
        dav.device.checkEmulator()
        val context = dav.context
        check(Vault.accounts(context).isEmpty())
        val account = Account("public-${dav.run}@example.test", "pass", "localhost", "localhost", 19970, 1)
        val store = PgpKeys(context)
        check(!store.file(account, false).baseFile.exists() && !store.file(account, true).baseFile.exists())
        val fingerprint = requireNotNull(args.getString("publicImportFingerprint"))
        require(fingerprint.matches(Regex("[A-F0-9]{40}")))
        fun decode(key: String): ByteArray {
            val encoded = requireNotNull(args.getString("publicImport$key"))
            require(encoded.length in 1..8192)
            return Base64.getUrlDecoder().decode(encoded)
        }
        fun example(key: String, future: Boolean): ByteArray {
            val bytes = decode(key)
            val armor = bytes.decodeToString(throwOnInvalidSequence = true).trim()
            require(armor.startsWith("-----BEGIN PGP PUBLIC KEY BLOCK-----"))
            require(armor.endsWith("-----END PGP PUBLIC KEY BLOCK-----"))
            require(!armor.contains("PRIVATE KEY") && armor.all { it in ' '..'~' || it in "\r\n\t" })
            val ring = requireNotNull(PGPainless.readKeyRing().publicKeyRing(bytes))
            check((ring.publicKey.creationTime.time > System.currentTimeMillis()) == future)
            if (!future) check(PgpText.fingerprint(ring) == fingerprint)
            return bytes
        }
        val recipient = decode("Recipient").decodeToString(throwOnInvalidSequence = true)
        require(validRecipient(recipient) && recipient.endsWith("@example.test"))
        val good = example("Good", false)
        val later = example("Later", true)
        check(!later.contentEquals(good))
        val text = decode("Text")
        require(text.decodeToString(throwOnInvalidSequence = true).trim() == "This is a contact note, not an OpenPGP key.")
        val resolver = context.contentResolver
        val sources = mutableListOf<Pair<String, Uri>>()
        fun add(label: String, bytes: ByteArray): Pair<String, Uri> {
            val group = if (editor) "public" else "storage"
            val name = "Leoposta-${dav.run}-$group-$label.txt"
            val uri = insertSource(resolver, name, "text/plain", bytes)
            return (name to uri).also { sources.add(it) }
        }
        fun noSecret() {
            check(PgpKeys(context).secret(account) == null)
            check(!store.file(account, true).baseFile.exists())
        }
        fun snapshot(): ByteArray {
            noSecret()
            val ring = checkNotNull(PgpKeys(context).certificate(account))
            check(PgpText.fingerprint(ring) == fingerprint)
            val disk = store.file(account, false).readFully()
            check(disk.isNotEmpty() && !disk.contentEquals(good) && !disk.contentEquals(ring.encoded))
            return disk
        }
        fun preserved(before: ByteArray) {
            assertTrue("Rejected import replaced the saved file", before.contentEquals(store.file(account, false).readFully()))
            assertTrue("Rejected import changed the saved key", before.contentEquals(snapshot()))
            check(Vault.accounts(context) == listOf(account))
            requireEmptyOutbox(context, account)
        }
        val previous = SSLContext.getDefault()
        val inst = InstrumentationRegistry.getInstrumentation()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            val valid = add("good", good)
            val future = add("later", later)
            SSLContext.setDefault(dav.tls)
            Vault.replace(context, listOf(account))
            requireEmptyOutbox(context, account)
            if (editor) {
                context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                dav.device.confirmPin(dav.ui, dav.pin, account.email)
                val activity = monitor.lastActivity as MainActivity
                val models = ViewModelProvider(activity)
                val session = compose.runOnIdle { models[UiSession::class.java] }
                val state = compose.runOnIdle { models[PgpSelection::class.java] }
                val documents = SystemDocuments(compose, dav.ui)
                dav.shown(hasText("Initial ${dav.run}"))
                dav.click("Schreiben")
                val destination = dav.shown(hasText("An") and hasSetTextAction() and isEnabled())
                destination.performTextReplacement(recipient)
                check(compose.runOnIdle { session.to == recipient && session.cc.isEmpty() && session.bcc.isEmpty() })
                val option = "OpenPGP · Nachrichtentext"
                val choose = "Öffentlich"
                fun controls() {
                    compose.waitUntil(180_000) {
                        compose.runOnUiThread {
                            session.account == account && session.to == recipient && session.page == Page.Write && !session.busy &&
                                !session.restoring && !session.sending && !session.uncertain
                        }
                    }
                    val button = hasText(choose) and hasClickAction() and !hasSetTextAction()
                    if (compose.onAllNodes(button).fetchSemanticsNodes().isEmpty()) dav.click(option)
                    dav.shown(button and isEnabled())
                }
                fun select(source: Pair<String, Uri>, expected: String, revision: Int) {
                    controls()
                    dav.click(choose)
                    compose.waitUntil(180_000) {
                        dav.ui.rootInActiveWindow?.packageName?.toString() == "com.android.documentsui" &&
                            compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED }
                    }
                    check(compose.runOnUiThread {
                        state.owner == account && !state.secret && state.uri == null && state.notice.isEmpty()
                    })
                    documents.select(source.first)
                    val dialog = dav.device.credentialWindow(dav.ui)
                    compose.waitUntil(120_000) { compose.runOnUiThread { state.uri != null } }
                    val selected = compose.runOnUiThread {
                        check(state.owner == account && !state.secret && state.notice.isEmpty())
                        requireNotNull(state.uri)
                    }
                    check(DocumentsContract.isDocumentUri(context, selected))
                    verifyName(resolver, selected, source.first)
                    if (source == valid) {
                        check(!store.file(account, false).baseFile.exists())
                    } else {
                        checkNotNull(PgpKeys(context).certificate(account))
                    }
                    check(compose.runOnUiThread { state.uri == selected && state.notice.isEmpty() })
                    dav.device.confirmPin(dav.ui, dav.pin, "Neue Nachricht", dialog)
                    compose.waitUntil(180_000) { compose.runOnUiThread { state.uri == null && state.notice.isNotBlank() } }
                    val original = if (source == valid) good else later
                    val input = requireNotNull(resolver.openInputStream(source.second)).use { PgpText.bounded(it, 512 * 1024) }
                    try {
                        check(input.contentEquals(original))
                    } finally {
                        input.fill(0)
                    }
                    controls()
                    dav.shown(hasText(expected))
                    check(compose.runOnIdle {
                        state.owner == account && !state.secret && state.notice == expected && state.revision == revision
                    })
                }
                val loaded = hasText("Für $recipient · $fingerprint")
                select(valid, "Importiert · $fingerprint", 1)
                dav.shown(loaded)
                val original = snapshot()
                select(future, "Import fehlgeschlagen. Schlüsseltyp und Kontoadresse prüfen.", 1)
                preserved(original)
                dav.shown(loaded)
            } else {
                val invalid = add("text", text)
                check(store.importFile(account, valid.second, false) == fingerprint)
                val original = snapshot()
                for (file in listOf(invalid, future)) {
                    verifyName(resolver, file.second, file.first)
                    val rejected = try {
                        store.importFile(account, file.second, false)
                        false
                    } catch (_: Exception) {
                        true
                    }
                    check(rejected)
                    preserved(original)
                }
            }
        } finally {
            SSLContext.setDefault(previous)
            try {
                inst.runOnMainSync { monitor.lastActivity?.finish() }
                inst.removeMonitor(monitor)
            } finally {
                try {
                    if (Vault.accounts(context) == listOf(account)) {
                        store.delete(account)
                        DraftStore(context).delete(account)
                        Offline(context).remove(account)
                        OfflineFlags(context).remove(account)
                        Vault.replace(context, emptyList())
                    }
                } finally {
                    try {
                        val removed = sources.asReversed().map { (name, uri) ->
                            runCatching {
                                verifyName(resolver, uri, name)
                                check(resolver.delete(uri, null, null) == 1)
                            }
                        }
                        check(removed.all { it.isSuccess })
                    } finally {
                        good.fill(0)
                        later.fill(0)
                        text.fill(0)
                    }
                }
            }
        }
        check(Vault.accounts(context).isEmpty())
        check(!store.file(account, false).baseFile.exists() && !store.file(account, true).baseFile.exists())
        dav.marker(if (editor) "Kept public key in editor" else "Kept public key in storage")
    }
}
