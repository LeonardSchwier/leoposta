package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class AddressBookTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun addCorrespondentsAndOpenExactMail() {
        assumeTrue("Requires the isolated IMAP and CardDAV runner",
            InstrumentationRegistry.getArguments().containsKey("addressRun"))
        val dav = DeviceDav(compose, "address")
        val run = dav.run
        val account = Account("people-$run@example.test", "pass", "localhost", "localhost", 19991, 1)
        val login = DavLogin("https://localhost:19992/people-$run/contacts/", "people-$run", "pass")
        val archive = "Filed carbon copy"
        val sender = "leonie@example.test"
        val recipient = "erik@example.test"
        dav.launch(account, login, DavKind.Contact, imap = true) { activity ->
            val session = compose.runOnUiThread { ViewModelProvider(activity)[UiSession::class.java] }
            val folder = Mailboxes.special(account, "Archive")
            dav.shown(hasText("Add people") and hasClickAction()).performClick()
            dav.shown(hasText("Contact source", substring = true))
            fun pick(email: String) {
                dav.click("Zu Kontakten hinzufügen")
                dav.shown(hasText("Person auswählen"))
                compose.onNodeWithText("elsewhere@example.test").assertDoesNotExist()
                dav.click(email)
            }
            fun save(name: String, email: String, count: Int) {
                pick(email)
                dav.shown(hasText("Neuer Kontakt"))
                dav.shown(hasText(login.url))
                dav.shown(hasSetTextAction() and hasText(name))
                dav.shown(hasSetTextAction() and hasText(email))
                dav.click("Speichern")
                dav.shown(hasText("Neu") and isEnabled())
                val contacts = dav.client.list(login)
                check(contacts.size == count)
                val person = contacts.single { it.document.field("FN") == name }
                check(person.document.values("EMAIL") == listOf(email))
                dav.click("Zurück")
                dav.shown(hasText("Contact source", substring = true))
            }
            save("Leonie Muster", sender, 1)
            save("Erik Beispiel", recipient, 2)
            dav.marker("Saved sender and recipient")
            pick(sender)
            dav.shown(hasText("Adresse bereits vorhanden"))
            dav.shown(hasText("Trotzdem hinzufügen") and isEnabled())
            dav.click("Abbrechen")
            dav.shown(hasText("Contact source", substring = true))
            check(dav.client.list(login).size == 2)
            dav.marker("Declined duplicate")

            compose.onNodeWithContentDescription("Zurück").performClick()
            dav.shown(hasContentDescription("Konten und Ordner")).performClick()
            dav.click("Kalender & Kontakte")
            dav.shown(hasText("Neu") and isEnabled())
            val search = hasContentDescription("E-Mails mit Leonie Muster") and hasClickAction()
            compose.waitUntil(180_000) {
                compose.onAllNodes(hasText("Suchen") and hasSetTextAction()).fetchSemanticsNodes().isNotEmpty()
            }
            compose.onNode(hasScrollToIndexAction()).performScrollToNode(search)
            dav.shown(search).performClick()
            dav.shown(hasText("3 Treffer"))
            for (subject in listOf("Add people", "Private copy", archive)) {
                val match = hasText(subject) and hasClickAction()
                compose.onNode(hasScrollToIndexAction() and hasAnyAncestor(isDialog())).performScrollToNode(match)
                dav.shown(match)
            }
            val stored = Mail.list(account, folder)
            check(stored.size == 2 && stored.none { it.read } && stored.count { it.subject == archive } == 1)
            val source = Mail.list(account, "INBOX")
            check(source.single { it.subject == "Add people" }.read)
            check(!source.single { it.subject == "Partial mailbox" }.read)
            dav.click(archive)
            dav.shown(hasText("Filed by the project", substring = true))
            check(compose.runOnIdle {
                session.account == account && session.page == Page.Reader && session.folder == folder &&
                    session.selected?.subject == archive && session.selected?.read == true
            })
            compose.onNodeWithContentDescription("Zurück").performClick()
            dav.shown(hasText(folder))
            dav.shown(hasText("Unrelated archived mail"))
            dav.shown(hasText(archive))
            check(compose.runOnIdle { session.letters.single { it.subject == "Unrelated archived mail" }.read.not() })
            dav.marker("Opened filed contact mail")
        }
    }
}
