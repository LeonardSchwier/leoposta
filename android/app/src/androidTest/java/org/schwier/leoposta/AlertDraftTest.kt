package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Rule
import org.junit.Test

class AlertDraftTest {
    @get:Rule val compose = deviceComposeRule()

    @Test fun restoredAndVisibleEditorsWinOverNotificationTaps() {
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        DeviceCredential(compose).checkEmulator()
        val setting = TestMonitoring(c)
        val a = Account("one@example.test", "fictional", "localhost", "localhost", 1, 1)
        val b = a.copy(email = "two@example.test")
        val accounts = listOf(a, b)
        val draft = Draft("reader@example.test", "Keep this draft", "Work in progress", null, null, emptyList(), false)
        val store = DraftStore(c)
        val alerts = AlertLaunch()
        val prefs = c.getSharedPreferences("mail_actions", 0)
        fun tap(owner: Account, folder: String) {
            val key = monitorKey(owner, folder)
            MailAlerts.publish(c, key)
            val record = requireNotNull(AlertRecord.parse(prefs.all[key]))
            compose.runOnUiThread { alerts.capture(AlertLaunch.ACTION, record.ticket) }
        }
        check(Vault.accounts(c).isEmpty() && prefs.all.isEmpty() && c.allowedMail())
        lateinit var session: UiSession
        try {
            Vault.replace(c, accounts)
            MonitorPlan.save(c, b, setOf("Work"))
            store.save(b, draft)
            Vault.setMonitoring(c, true)
            tap(b, "Work")
            compose.setContent {
                session = viewModel()
                Leoposta(accounts, { error("Unexpected add") }, { error("Unexpected removal") }, true, {}, alerts)
            }
            compose.waitUntil(90_000) { compose.onNodeWithText(draft.subject).isDisplayed() }
            compose.runOnIdle {
                check(session.page == Page.Write && session.account == b && session.folder == "INBOX")
                check(session.body == draft.body && alerts.ticket == null)
            }
            tap(a, "INBOX")
            compose.waitUntil(90_000) { compose.runOnUiThread { alerts.ticket == null } }
            compose.onNodeWithText(draft.subject).assertIsDisplayed()
            compose.runOnIdle {
                check(session.page == Page.Write && session.account == b && session.folder == "INBOX")
                check(session.body == draft.body && session.to == draft.to)
            }
            check(prefs.all.isEmpty() && store.read(b)?.subject == draft.subject)
            compose.runOnIdle { session.schedule(System.currentTimeMillis() + 3_600_000L) }
            val undo = compose.onNodeWithText("Zurücknehmen")
            compose.waitUntil(90_000) { undo.isDisplayed() }
            val token = Outbox.list(c, b).single().token
            tap(a, "INBOX")
            compose.waitUntil(90_000) { compose.runOnUiThread { alerts.ticket == null } }
            compose.runOnIdle {
                check(session.page == Page.Inbox && session.account == b && session.undoToken == token)
            }
            undo.assertIsDisplayed().performClick()
            compose.waitUntil(90_000) { compose.onNodeWithText(draft.subject).isDisplayed() }
            check(Outbox.list(c, b).isEmpty() && store.read(b)?.body == draft.body)
        } finally {
            setting.restore {
                MonitorPlan.cancel(c)
                for (account in accounts) MonitorPlan.remove(c, account)
                if (Vault.accounts(c) == accounts) {
                    Outbox.remove(c, b)
                    store.delete(b)
                    Vault.replace(c, emptyList())
                }
            }
        }
    }

    @Test fun inboxActionsAndSelectionSurviveAnAlert() {
        val c = InstrumentationRegistry.getInstrumentation().targetContext
        DeviceCredential(compose).checkEmulator()
        val setting = TestMonitoring(c)
        val a = Account("one@example.test", "fictional", "localhost", "localhost", 1, 1)
        val b = a.copy(email = "two@example.test")
        val accounts = listOf(a, b)
        val alerts = AlertLaunch()
        val prefs = c.getSharedPreferences("mail_actions", 0)
        val key = monitorKey(b, "INBOX")
        lateinit var session: UiSession
        lateinit var work: InboxWork
        fun tap() {
            MailAlerts.publish(c, key)
            val record = requireNotNull(AlertRecord.parse(prefs.all[key]))
            compose.runOnUiThread { alerts.capture(AlertLaunch.ACTION, record.ticket) }
            compose.waitUntil(90_000) { compose.runOnUiThread { alerts.ticket == null } }
            compose.runOnIdle { check(session.account == a && session.page == Page.Inbox) }
        }
        check(Vault.accounts(c).isEmpty() && prefs.all.isEmpty() && c.allowedMail())
        try {
            Vault.replace(c, accounts)
            Vault.setMonitoring(c, true)
            compose.setContent {
                session = viewModel()
                work = viewModel()
                Leoposta(accounts, { error("Unexpected add") }, { error("Unexpected removal") }, true, {}, alerts)
            }
            compose.waitUntil(90_000) {
                compose.runOnUiThread { session.account == a && !session.restoring && !session.busy && session.alertSurface }
            }
            compose.runOnIdle {
                session.feedback = ""
                session.letters = listOf(Letter(14, "sender@example.test", "Keep this selection", 123, false, false))
                work.bind(a, "INBOX")
                work.working = true
            }
            compose.onNodeWithText("Aktion läuft …").assertIsDisplayed()
            tap()
            compose.runOnIdle {
                work.rememberMove(InboxBatch(mapOf(15L to 17L), 0, 0, "Archive"))
                work.notice = "Verschoben"
                work.working = false
            }
            tap()
            compose.onNodeWithText("Rückgängig").assertIsDisplayed()
            compose.onNodeWithContentDescription("Hinweis schließen").performClick()
            compose.onNodeWithText("Keep this selection").performTouchInput { longClick() }
            compose.onNodeWithContentDescription("Auswahl aufheben").assertIsDisplayed()
            tap()
            compose.onNodeWithContentDescription("Auswahl aufheben").assertIsDisplayed().performClick()
            tapAfterSelection(alerts, c, key, session, b)
        } finally {
            setting.restore {
                MonitorPlan.cancel(c)
                for (account in accounts) {
                    MonitorPlan.remove(c, account)
                    Offline(c).remove(account)
                    OfflineFlags(c).remove(account)
                }
                if (Vault.accounts(c) == accounts) Vault.replace(c, emptyList())
            }
        }
    }

    private fun tapAfterSelection(alerts: AlertLaunch, c: android.content.Context, key: String, session: UiSession, b: Account) {
        MailAlerts.publish(c, key)
        val record = requireNotNull(AlertRecord.parse(c.getSharedPreferences("mail_actions", 0).all[key]))
        compose.runOnUiThread { alerts.capture(AlertLaunch.ACTION, record.ticket) }
        compose.waitUntil(90_000) {
            compose.runOnUiThread {
                alerts.ticket == null && session.account == b && session.page == Page.Inbox && !session.busy && !session.restoring
            }
        }
    }
}
