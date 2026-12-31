package org.schwier.leoposta

import android.app.Instrumentation
import android.app.Application
import android.content.Context
import android.os.Bundle
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.lifecycle.viewModelScope
import androidx.test.platform.app.InstrumentationRegistry
import javax.net.ssl.SSLContext
import kotlinx.coroutines.job
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class CombinedInboxTest {
    @get:Rule val compose = deviceComposeRule()

    @Test fun flagOneAccountAndOpenTheOther() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated inbox runner", args.containsKey("inboxRun"))
        val run = requireNotNull(args.getString("inboxRun"))
        require(run.matches(Regex("[a-f0-9]{16}")))
        val inst = InstrumentationRegistry.getInstrumentation()
        val context = inst.targetContext
        val device = DeviceCredential(compose)
        device.checkEmulator()
        val accounts = listOf("one", "two").map {
            Account("$it-$run@example.test", "pass", "localhost", "localhost", 19997, 19467)
        }
        check(Vault.accounts(context).isEmpty()) { "Use an empty test emulator" }
        val previous = SSLContext.getDefault()
        try {
            SSLContext.setDefault(device.loopback(requireNotNull(args.getString("inboxCert"))))
            Vault.replace(context, accounts)
            val saved = Vault.accounts(context)
            check(saved == accounts)
            checkAbandonedOpen(context, saved.first())
            checkFolderSwitch(context, saved.first(), run)
            verified(inst, "Folder switch kept both messages unread $run")
            checkStorage(context, saved)
            val imports = AccountImportState()
            val visible = mutableStateOf(false)
            compose.setContent {
                Leoposta(saved, { error("Unexpected add") }, { error("Unexpected remove") }, false, {})
                AccountColorWarning(imports, visible.value)
            }
            imports.saveColor(AccountAddition(saved.first(), AccountColor.Orange)) { _, _ ->
                throw java.io.IOException("Test fixture unavailable")
            }
            val warning = "Kontofarbe nicht gespeichert"
            compose.onNodeWithText(warning).assertDoesNotExist()
            compose.runOnIdle { visible.value = true }
            shown(warning)
            shown("Verstanden").performClick()
            compose.onNodeWithText(warning).assertDoesNotExist()
            check(!imports.warning.value && Vault.accounts(context) == saved)
            val older = "Older $run"
            val newer = "Newer $run"
            shown(older)
            compose.onNode(hasSetTextAction()).assertIsDisplayed()
            compose.onNodeWithContentDescription("Schnellzugriff").assertIsDisplayed()
            checkSettings(context, saved)
            verified(inst, "Account colors verified $run")
            compose.onNodeWithContentDescription("Konten und Ordner").performClick()
            shown("Alle Posteingänge").performClick()
            val old = shown(older).assert(hasText(saved[0].email)).assert(hasContentDescription("Kontofarbe Rosa"))
            val recent = shown(newer).assert(hasText(saved[1].email)).assert(hasContentDescription("Kontofarbe Grün"))
            check(recent.fetchSemanticsNode().boundsInRoot.top < old.fetchSemanticsNode().boundsInRoot.top)
            compose.onNodeWithContentDescription("Suchen").assertDoesNotExist()
            compose.onNodeWithContentDescription("Suche").assertDoesNotExist()
            checkCombinedControls()
            for (read in listOf(true, false)) {
                old.performSemanticsAction(SemanticsActions.OnLongClick) { check(it()) }
                recent.performClick()
                shown("2 ausgewählt")
                checkCombinedControls()
                val action = if (read) InboxChange.Read else InboxChange.Unread
                compose.onNodeWithContentDescription(action.title).performClick()
                shown("2 bestätigt")
                for (account in saved) {
                    val message = Mail.list(account, "INBOX").single()
                    check(message.read == read && !message.starred) { "Unexpected flags after shared selection" }
                }
            }
            compose.onNode(hasContentDescription(InboxChange.Star.title) and hasAnyAncestor(hasText(older))).performClick()
            shown("1 bestätigt")
            compose.onNode(hasContentDescription(InboxChange.Unstar.title) and hasAnyAncestor(hasText(older))).assertIsDisplayed()
            recent.performClick()
            val body = hasText("Second body $run", substring = true)
            compose.waitUntil(180_000) { compose.onAllNodes(body).fetchSemanticsNodes().isNotEmpty() }
            compose.onNode(body).performScrollTo().assertIsDisplayed()
            compose.onNodeWithText(saved[1].email).assertIsDisplayed()
            compose.onNodeWithText("First body $run", substring = true).assertDoesNotExist()
            verified(inst, "Inbox ownership verified $run")
        } finally {
            try {
                if (Vault.accounts(context) == accounts) {
                    for (account in accounts) {
                        val store = DraftStore(context)
                        store.delete(account)
                        store.deleteSignature(account)
                        DraftStore(context, "account-color").delete(account)
                        OfflineFlags(context).remove(account)
                        Offline(context).remove(account)
                    }
                    Vault.replace(context, emptyList())
                }
                check(Vault.accounts(context).isEmpty())
            } finally {
                SSLContext.setDefault(previous)
            }
        }
    }

    private fun checkCombinedControls() {
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
        compose.onNodeWithContentDescription("Schnellzugriff").assertDoesNotExist()
        compose.onNodeWithContentDescription("Konten und Ordner").assertDoesNotExist()
        compose.onNodeWithText("Posteingang").assertDoesNotExist()
    }

    private fun checkAbandonedOpen(context: Context, account: Account) {
        val letter = Mail.list(account, "INBOX").single()
        check(!letter.read)
        val store = DraftStore(context)
        check(store.read(account) == null)
        store.save(account, Draft("", "Restored", "Keep this", null, null, emptyList(), false))
        val session = compose.runOnUiThread {
            UiSession(context.applicationContext as Application).apply { switchTo(account, letter) }
        }
        compose.waitUntil(90_000) { compose.runOnUiThread { session.page == Page.Write && !session.restoring } }
        compose.runOnUiThread { session.finishDraft(delete = false) }
        compose.waitUntil(180_000) {
            compose.runOnUiThread {
                session.page != Page.Write && !session.sending && !session.busy &&
                    (session.letters.isNotEmpty() || session.feedback.isNotEmpty())
            }
        }
        check(session.letters.single().uid == letter.uid)
        if (session.page == Page.Reader) check(session.content.contains("First body")) {
            "The abandoned request reached the reader but did not load the message"
        }
        check(!Mail.list(account, "INBOX").single().read) {
            "A deferred open marked unread mail as read after keeping a restored draft"
        }
        check(session.page == Page.Inbox && session.selected == null) {
            "An old open request reached the reader after draft restoration"
        }
        check(store.read(account)?.body == "Keep this")
        store.delete(account)
    }

    private fun checkFolderSwitch(context: Context, account: Account, run: String) {
        val letter = Mail.list(account, "INBOX").single()
        val folder = Mailboxes.special(account, "Archive")
        val archive = Mail.list(account, folder).single()
        check(letter.uid.toInt() == archive.uid.toInt() && archive.subject == "Archived $run")
        check(!letter.read && !archive.read)
        Offline(context).remove(account)
        fun snapshots() = context.cacheDir.resolve("offline").walkTopDown()
            .filter { it.isFile && it.name.length == 64 && it.length() > 0 }.toSet()
        val before = snapshots()
        val session = compose.runOnUiThread { UiSession(context.applicationContext as Application) }
        val fetch = synchronized(MailRules) {
            compose.runOnUiThread { session.switchTo(account, letter) }
            compose.waitUntil(120_000) { snapshots().any { it !in before } }
            val job = compose.runOnUiThread {
                check(session.busy && !session.restoring && session.folder == "INBOX")
                val pending = session.viewModelScope.coroutineContext.job.children.single()
                session.chooseFolder(folder)
                pending
            }
            compose.waitUntil(120_000) { compose.runOnUiThread { !session.busy } }
            check(job.isCancelled && !job.isCompleted)
            check(session.letters.single().uid == archive.uid)
            job
        }
        compose.waitUntil(90_000) { fetch.isCompleted }
        compose.runOnIdle {
            check(session.page == Page.Inbox && session.folder == folder && session.selected == null)
            check(session.letters.single().subject == archive.subject && !session.letters.single().read)
        }
        check(!Mail.list(account, "INBOX").single().read)
        check(!Mail.list(account, folder).single().read)
    }

    private fun checkStorage(context: Context, accounts: List<Account>) {
        val store = DraftStore(context)
        val a = accounts.first()
        check(store.read(a) == null && store.color(a) == null)
        store.save(a, Draft("", "Saved", "Still here", null, null, emptyList(), false))
        store.setSignature(a, "Signature")
        store.setColor(a, AccountColor.Purple)
        val reopened = DraftStore(context)
        check(reopened.color(a) == AccountColor.Purple && reopened.color(accounts.last()) == null)
        check(!store.file(a, "account-color").readFully().decodeToString().contains("purple"))
        reopened.setColor(a, null)
        check(store.color(a) == null && !store.file(a, "account-color").baseFile.exists())
        check(store.read(a)?.body == "Still here" && store.signature(a) == "Signature")
        check(Vault.accounts(context) == accounts)
        store.delete(a)
    }

    private fun checkSettings(context: Context, accounts: List<Account>) {
        compose.onNodeWithContentDescription("Konten und Ordner").performClick()
        shown("Konto hinzufügen").performClick()
        shown("Import, Export & Kontostatus").performClick()
        val button = compose.onNodeWithTag("account-color-0")
        compose.waitUntil(90_000) { compose.onAllNodes(hasTestTag("account-color-0") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        button.performScrollTo().assert(hasText("Kontofarbe · Automatisch")).performClick()
        compose.onNodeWithText("Rosa").performScrollTo().performClick()
        compose.waitUntil(90_000) { compose.onAllNodes(hasText("Kontofarbe · Rosa") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
        button.assert(hasText("Kontofarbe · Rosa"))
        val reopened = DraftStore(context)
        check(reopened.color(accounts[0]) == AccountColor.Pink && reopened.color(accounts[1]) == null)
        check(reopened.signature(accounts[0]) == "Signature")
        compose.onNodeWithText("Zurück").performScrollTo().performClick()
        shown("Abbrechen").performClick()
        shown("Schreiben")
    }

    private fun shown(label: String): SemanticsNodeInteraction {
        val node = compose.onNodeWithText(label)
        compose.waitUntil(180_000) { node.isDisplayed() }
        return node.assertIsDisplayed()
    }

    private fun verified(inst: Instrumentation, value: String) {
        inst.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$value\n")
        })
    }
}
