package org.schwier.leoposta

import android.content.Intent
import android.os.Process
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import javax.net.ssl.SSLContext
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class InviteDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var account: Account
    private lateinit var login: DavLogin

    @Test fun invitationAndCalendar() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated mail and calendar runner", args.containsKey("inviteRun"))
        val run = requireNotNull(args.getString("inviteRun")).also { require(it.matches(Regex("[a-f0-9]{16}"))) }
        val phase = requireNotNull(args.getString("invitePhase"))
        account = Account("calendar-$run@example.test", "pass", "localhost", "localhost", 19983, 19469)
        login = DavLogin("https://localhost:19982/calendar-$run/default/", "calendar-$run", "pass")
        if (phase == "cleanup") {
            cleanup()
            return
        }
        dav = DeviceDav(compose, "invite")
        if (phase == "submit" || phase == "resume") {
            uncertain(phase == "submit")
        } else {
            dav.launch(account, login, DavKind.Event, imap = true) { activity ->
                try {
                    when (phase) {
                        "answers" -> answers()
                        "suggestions" -> suggestions()
                        "guard" -> exclusions(activity)
                        else -> error("Unknown invitation test")
                    }
                    requireEmptyOutbox(dav.context, account)
                } finally {
                    DraftStore(dav.context).deleteReplies(account)
                }
            }
        }
        dav.marker("Verified invitation $phase pid=" + Process.myPid())
    }

    private fun open(subject: String) {
        val row = hasText(subject) and hasClickAction()
        compose.waitUntil(180_000) {
            compose.onAllNodes(row).fetchSemanticsNodes(atLeastOneRootRequired = false).isNotEmpty()
        }
        dav.shown(row).performClick()
    }

    private fun back() {
        dav.shown(hasContentDescription("Zurück") and hasClickAction()).performClick()
    }

    private fun destination() {
        dav.click("Teilnehmen · meet.jit.si")
        dav.shown(hasText("Bei meet.jit.si teilnehmen?"))
        dav.shown(hasText("https://meet.jit.si/WeeklyPlanning"))
        dav.click("Abbrechen")
    }

    private fun answers() {
        open("Meeting request")
        dav.shown(hasText("Weekly planning"))
        destination()
        dav.click("Zusagen")
        dav.shown(hasText("Antwort an host-${dav.run}@example.test"))
        dav.shown(hasText("Von " + account.email))
        dav.shown(hasText("In Kalender eintragen") and isToggleable()).assertIsOn()
        dav.click("Abbrechen")
        check(dav.client.list(login, DavKind.Event).isEmpty())
        check(DraftStore(dav.context).read(account) == null)
        dav.click("Zusagen")
        dav.click("Antwort senden")
        dav.shown(hasText("Zusage gesendet"))
        val first = dav.client.list(login, DavKind.Event).single()
        check(first.document.field("SUMMARY") == "Weekly planning" && first.document.meetingLinks().size == 1)
        check(listOf("ORGANIZER", "ATTENDEE", "VALARM", "METHOD:").none { it in first.document.raw })
        compose.onNodeWithText("Zusagen").assertIsNotEnabled()
        dav.click("Vielleicht")
        dav.shown(hasText("Bereits im Kalender"))
        dav.click("Antwort senden")
        dav.shown(hasText("Vorläufige Zusage gesendet"))
        check(dav.client.list(login, DavKind.Event).single().etag == first.etag)
        dav.click("Absagen")
        dav.shown(hasText("Aus Kalender entfernen") and isToggleable()).assertIsOff().performClick()
        dav.click("Antwort senden")
        dav.shown(hasText("Absage gesendet"))
        check(dav.client.list(login, DavKind.Event).isEmpty())
        back()
        open("Meeting request")
        dav.shown(hasText("Absage gesendet"))
        compose.onNodeWithText("Absagen").assertIsNotEnabled()
        dav.marker("Three distinct replies and personal copy checked")
        dav.click("Zusagen")
        dav.shown(hasText("In Kalender eintragen") and isToggleable()).assertIsOn()
        dav.marker("Disconnect invitation IMAP")
        compose.waitUntil(60_000) {
            try {
                java.net.Socket().use { it.connect(java.net.InetSocketAddress("127.0.0.1", account.imapPort), 1000) }
                false
            } catch (_: java.net.ConnectException) {
                true
            }
        }
        dav.click("Antwort senden")
        dav.shown(hasText("Original nicht bestätigt. Bitte Mail online neu öffnen."))
        dav.shown(hasText("Zum Kalender hinzufügen")).assertIsNotEnabled()
        dav.shown(hasText("Entfernen prüfen")).assertIsNotEnabled()
        for (label in listOf("Zusagen", "Vielleicht", "Absagen")) {
            dav.shown(hasText(label)).assertIsNotEnabled()
        }
        check(dav.client.list(login, DavKind.Event).isEmpty())
        back()
        open("Meeting request")
        dav.shown(hasText("Offline · Lesestatus zum Abgleich gespeichert"))
        dav.shown(hasText("Meeting body", substring = true))
        compose.onNodeWithText("Zusagen").assertDoesNotExist()
        compose.onNodeWithText("Zum Kalender hinzufügen").assertDoesNotExist()
        dav.marker("Invitation offline actions stopped")
    }

    private fun suggestions() {
        for ((i, message) in listOf("AW: Planung", "Planning call", "Reservation").withIndex()) {
            open(message)
            dav.shown(hasText("Terminvorschlag"))
            dav.click("Zum Kalender hinzufügen")
            dav.shown(hasText(login.url))
            dav.shown(hasText("In Kalender eintragen") and hasClickAction())
            if (i == 0) {
                dav.click("Abbrechen")
                check(dav.client.list(login, DavKind.Event).isEmpty())
                dav.click("Zum Kalender hinzufügen")
            }
            dav.click("In Kalender eintragen")
            dav.shown(hasText("Termin eingetragen."))
            check(dav.client.list(login, DavKind.Event).size == i + 1)
            dav.click("Zum Kalender hinzufügen")
            dav.shown(hasText("Bereits im Kalender"))
            back()
        }
        dav.marker("Three appointment types saved once")
    }

    private fun exclusions(activity: MainActivity) {
        open("Refused sender")
        dav.shown(hasText("Your table is booked.", substring = true))
        compose.onNodeWithText("Terminvorschlag").assertDoesNotExist()
        back()
        open("Blocked meeting")
        dav.shown(hasText("Meeting body", substring = true))
        compose.onNodeWithText("Zusagen").assertDoesNotExist()
        compose.onNodeWithText("Zum Kalender hinzufügen").assertDoesNotExist()
        back()
        open("Calendar file")
        dav.shown(hasText("Weekly planning"))
        compose.onNodeWithText("Zusagen").assertDoesNotExist()
        dav.click("Zum Kalender hinzufügen")
        dav.shown(hasText("In Kalender eintragen") and hasClickAction())
        val files = compose.runOnUiThread { ViewModelProvider(activity)[DavFileSession::class.java] }
        val grant = compose.runOnUiThread { requireNotNull(files.access) }
        check(compose.runOnUiThread { activity.moveTaskToBack(true) })
        compose.waitUntil(180_000) {
            compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED && files.access == null }
        }
        foreground(activity)
        check(compose.runOnUiThread { files.access != null && files.access !== grant })
        check(dav.client.list(login, DavKind.Event).isEmpty())
        compose.onNodeWithText("In Kalender eintragen").assertDoesNotExist()
        val session = compose.runOnUiThread { ViewModelProvider(activity)[UiSession::class.java] }
        if (compose.runOnIdle { session.page == Page.Inbox }) open("Calendar file")
        dav.click("Zum Kalender hinzufügen")
        dav.click("In Kalender eintragen")
        dav.shown(hasText("Termin eingetragen."))
        back()
        dav.shown(hasContentDescription("Konten und Ordner")).performClick()
        dav.click("Kalender & Kontakte")
        dav.click("Kalender")
        dav.shown(hasText("1 Eintrag"))
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("Alle") and hasClickAction())
        dav.click("Alle")
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText("Teilnehmen · meet.jit.si"))
        destination()
        dav.click("Zurück")
        dav.shown(hasText("Kalender & Kontakte"))
        val junk = Mailboxes.special(account, "Junk")
        compose.onNode(hasScrollToIndexAction()).performScrollToNode(hasText(junk) and hasClickAction())
        dav.click(junk)
        open("Junk offer")
        dav.shown(hasText("Your table is booked.", substring = true))
        compose.onNodeWithText("Terminvorschlag").assertDoesNotExist()
        dav.marker("Blocked invitations lock cancellation and join prompts checked")
    }

    private fun foreground(activity: MainActivity) {
        dav.context.startActivity(Intent(dav.context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        dav.device.confirmPin(dav.ui, dav.pin, account.email)
        dav.install(activity)
    }

    private fun cleanup() {
        DeviceCredential(compose).checkEmulator()
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val accounts = Vault.accounts(context)
        if (accounts.isEmpty()) return
        check(accounts == listOf(account))
        requireEmptyOutbox(context, account)
        val store = DraftStore(context)
        check(store.read(account) == null)
        store.deleteReplies(account)
        Offline(context).remove(account)
        OfflineFlags(context).remove(account)
        Vault.replace(context, emptyList())
        check(Vault.accounts(context).isEmpty())
    }

    private fun uncertain(submit: Boolean) {
        val ctx = dav.context
        dav.device.checkEmulator()
        if (submit) {
            check(Vault.accounts(ctx).isEmpty())
            Vault.replace(ctx, listOf(account))
        } else check(Vault.accounts(ctx) == listOf(account))
        val inst = InstrumentationRegistry.getInstrumentation()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        val previous = SSLContext.getDefault()
        var preserve = false
        try {
            SSLContext.setDefault(dav.tls)
            ctx.startActivity(Intent(ctx, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            dav.device.confirmPin(dav.ui, dav.pin, account.email)
            if (!submit) {
                open("Changed request")
                dav.shown(hasText("Changed planning"))
                dav.shown(hasText("Bitte die ursprüngliche Einladung mit Stand ", substring = true))
                compose.onNodeWithText("Als zugestellt bestätigen").assertDoesNotExist()
                compose.onNodeWithText("Vielleicht").assertIsNotEnabled()
                back()
            }
            open("Uncertain reply")
            dav.shown(hasText("Weekly planning"))
            if (submit) {
                dav.click("Vielleicht")
                dav.shown(hasText("Antwort an dropped-once-${dav.run}@example.test"))
                dav.click("Antwort senden")
            }
            dav.shown(hasText("Versand der Antwort unklar"))
            compose.onNodeWithText("Vielleicht").assertIsNotEnabled()
            compose.onNodeWithText("Absagen").assertIsNotEnabled()
            val activity = monitor.lastActivity as MainActivity
            val invite = compose.runOnIdle {
                requireNotNull(ViewModelProvider(activity)[UiSession::class.java].parsed?.offers?.invitation)
            }
            val store = DraftStore(ctx)
            check(store.read(account) == null)
            check(store.replies(account).find(invite)?.status == InviteStatus.Pending)
            val encrypted = store.file(account, "invitation-replies").readFully()
            check(encrypted.size > 28 && !encrypted.decodeToString().contains("TENTATIVE"))
            requireEmptyOutbox(ctx, account)
            if (!submit) {
                dav.click("Als zugestellt bestätigen")
                dav.shown(hasText("Zustellung geprüft?"))
                dav.click("Zustellung bestätigt")
                dav.shown(hasText("Vorläufige Zusage gesendet"))
                compose.onNodeWithText("Vielleicht").assertIsNotEnabled()
                check(store.replies(account).find(invite)?.status == InviteStatus.Sent)
            }
            preserve = submit
        } finally {
            SSLContext.setDefault(previous)
            inst.runOnMainSync { monitor.lastActivity?.finish() }
            inst.removeMonitor(monitor)
            if (!preserve) cleanup()
        }
    }
}
