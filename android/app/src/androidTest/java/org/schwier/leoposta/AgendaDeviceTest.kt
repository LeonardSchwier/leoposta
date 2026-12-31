package org.schwier.leoposta

import android.content.Intent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Locale
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class AgendaDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var data: JSONObject
    private lateinit var focus: LocalDate
    private lateinit var login: DavLogin
    private val wire = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss", Locale.ROOT)

    @Test fun navigatingAndEditingTheSelectedCalendar() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated calendar runner", args.containsKey("agendaRun"))
        dav = DeviceDav(compose, "agenda")
        val owner = "agenda-" + dav.run
        val account = Account("$owner@example.test", "pass", "localhost", "localhost", 1, 1)
        val encoded = requireNotNull(args.getString("agendaData"))
        require(encoded.length <= 8192)
        data = JSONObject(Base64.getUrlDecoder().decode(encoded).decodeToString(throwOnInvalidSequence = true))
        check(data.getInt("version") == 1 && data.getString("slug") == "schedule")
        focus = LocalDate.parse(data.getString("focus"))
        login = DavLogin("https://localhost:19984/$owner/schedule/", owner, "pass")
        dav.launch(account, login, DavKind.Event) { activity ->
            dav.foldersFromInbox()
            open()
            when (requireNotNull(args.getString("agendaPhase"))) {
                "views" -> views()
                "conflict" -> conflict(account, activity)
                else -> error("Unknown calendar journey")
            }
        }
    }

    private fun open() {
        dav.click("Kalender & Kontakte")
        dav.click("Kalender")
        val count = data.getJSONArray("events").length() + if (data.getBoolean("extraDate")) 1 else 0
        dav.shown(hasText("$count Einträge"))
        dav.click("Kalenderansicht")
        dav.click("Zu Datum")
        val input = hasText("Datum (JJJJ-MM-TT)") and hasSetTextAction()
        dav.shown(input).performTextReplacement("2027-02-29")
        compose.onNodeWithText("Anzeigen").assertIsNotEnabled()
        dav.shown(input).performTextReplacement(focus.toString())
        dav.click("Anzeigen")
        val total = if (data.getBoolean("extraDate")) 4 else 3
        dav.shown(hasContentDescription("$focus · $total Termine"))
    }

    private fun meeting(start: String, end: String, name: String = "Planning") =
        hasContentDescription("$focus · $start–$end · $name") and hasClickAction()

    private fun original() = meeting("09:00", "10:30")

    private fun listItem(matcher: SemanticsMatcher) {
        dav.shown(hasScrollToIndexAction()).performScrollToNode(matcher)
        dav.shown(matcher)
    }

    private fun views() {
        dav.shown(hasContentDescription(data.getString("monthStart") + " · 0 Termine"))
        dav.shown(hasContentDescription(data.getString("monthEnd") + " · 0 Termine"))
        dav.shown(hasContentDescription(focus.plusDays(2).toString() + " · 1 Termin"))
        dav.click("Jahr")
        dav.shown(hasText(focus.year.toString()))
        listItem(hasContentDescription("2027-02-28 · 1 Termin"))
        listItem(hasContentDescription("2027-03-01 · 1 Termin"))
        dav.click("Agenda")
        dav.shown(hasText("$focus – ${focus.plusDays(29)}"))
        for (i in 0 until data.getJSONArray("days").length()) {
            val day = data.getJSONArray("days").getJSONObject(i)
            val n = day.getJSONArray("uids").length()
            val suffix = if (n == 1) "1 Termin" else "$n Termine"
            listItem(hasContentDescription(day.getString("date") + " · " + suffix))
        }
        compose.onNodeWithText("Later day", substring = true).assertDoesNotExist()
        dav.click("Woche")
        dav.shown(hasContentDescription(data.getString("weekStart") + " · 0 Termine"))
        compose.onNodeWithContentDescription("2027-02-11 · 2 Termine").performScrollTo().assertIsDisplayed()
        dav.shown(hasContentDescription("2027-02-11 · 23:00–24:00 · Briefing"))
        compose.onNode(hasContentDescription("2027-02-12 · 00:00", substring = true) and
            hasContentDescription("Briefing", substring = true)).assertDoesNotExist()
        dav.shown(hasContentDescription("2027-02-12 · Ganztägig · Trip"))
        dav.click("Tag")
        val a = dav.shown(original()).fetchSemanticsNode().boundsInRoot
        val b = dav.shown(meeting("10:00", "11:00", "Call")).fetchSemanticsNode().boundsInRoot
        check(a.top < b.top && a.bottom > b.top && a.right <= b.left + 1)
        dav.shown(hasContentDescription("$focus · Ganztägig · Trip"))
        dav.marker("Calendar views verified")

        val create = data.getJSONObject("create")
        val at = focus.atTime(create.getInt("hour"), 0)
        val until = at.plusMinutes(create.getLong("duration"))
        dav.shown(hasContentDescription("Termin am $focus um " + at.toLocalTime())).performClick()
        dav.shown(hasText("Neuer Eintrag"))
        dav.shown(hasText("Beginn") and hasSetTextAction()).assertTextContains("$focus " + at.toLocalTime() + ":00")
        dav.shown(hasText("Ende (exklusiv)") and hasSetTextAction()).assertTextContains("$focus " + until.toLocalTime() + ":00")
        dav.shown(hasText("Titel") and hasSetTextAction()).performTextReplacement(create.getString("title"))
        dav.click("Speichern")
        val lunch = meeting(at.toLocalTime().toString(), until.toLocalTime().toString(), create.getString("title"))
        dav.shown(lunch)
        check(dav.client.list(login, DavKind.Event).single { it.document.field("SUMMARY") == create.getString("title") }
            .document.property("DTSTART") == "DTSTART:" + at.format(wire))
        dav.marker("Hour created")

        val move = data.getJSONObject("move")
        shift(original(), move, false)
        val moved = meeting("09:30", "11:00")
        dav.shown(moved)
        dav.marker("Timed event moved")
        shift(moved, data.getJSONObject("resize"), true)
        dav.shown(meeting("09:30", "11:15"))
        dav.marker("Timed event resized")
        dav.click("Zur Kalenderliste")
        dav.shown(hasText("Kalenderansicht"))
    }

    private fun selected() = dav.client.list(login, DavKind.Event).single {
        it.document.field("UID") == data.getJSONObject("move").getString("uid")
    }

    private fun shift(event: SemanticsMatcher, change: JSONObject, resize: Boolean) {
        val node = dav.shown(event)
        node.performScrollTo()
        val before = selected()
        node.performTouchInput {
            val start = Offset(center.x, if (resize) height - 12f else height * 0.2f)
            val distance = height * change.getInt("minutes") / 90f
            down(start)
            advanceEventTime(900)
            moveBy(Offset.Zero)
            moveBy(Offset(0f, distance / 2))
            moveBy(Offset(0f, distance / 2))
            up()
        }
        dav.shown(hasText(if (resize) "Dauer ändern?" else "Termin verschieben?"))
        check(selected().etag == before.etag)
        dav.click("Zeit übernehmen")
        val newEnd = if (resize) "11:15" else "11:00"
        dav.shown(meeting("09:30", newEnd))
        val after = selected()
        check(after.etag != before.etag)
        check(after.document.property("DTSTART") == "DTSTART:" + change.getString("start"))
        check(after.document.property("DTEND") == "DTEND:" + change.getString("end"))
        check(after.document.field("CATEGORIES") == "Retained")
    }

    private fun preview() {
        dav.shown(original()).performClick()
        dav.click("15 Min. später")
        dav.shown(hasText("Termin verschieben?"))
        dav.shown(hasText("09:15", substring = true))
    }

    private fun verifySeriesPrompt() {
        val extra = meeting("17:00", "18:00", "Other date")
        dav.shown(extra).performClick()
        compose.onNodeWithText("Diesen löschen").assertDoesNotExist()
        dav.click("Serie bearbeiten")
        dav.shown(hasText("Änderungen betreffen die ganze Serie."))
        dav.click("Abbrechen")
        dav.shown(extra).performClick()
        dav.click("Serie löschen")
        dav.shown(hasText("Ganze Serie löschen?"))
        dav.click("Abbrechen")
        dav.shown(extra)
        dav.marker("Series actions cancelled")
    }

    private fun conflict(account: Account, activity: MainActivity) {
        val files = compose.runOnUiThread { ViewModelProvider(activity)[DavFileSession::class.java] }
        val grant = compose.runOnUiThread { requireNotNull(files.access) }
        val before = selected()
        dav.click("Tag")
        verifySeriesPrompt()
        preview()
        dav.click("Abbrechen")
        dav.shown(original())
        check(selected().etag == before.etag)
        preview()
        check(compose.runOnUiThread { activity.moveTaskToBack(true) })
        compose.waitUntil(120_000) {
            compose.runOnUiThread { activity.lifecycle.currentState == Lifecycle.State.CREATED && files.access == null }
        }
        dav.context.startActivity(Intent(dav.context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        dav.unlockFolders(account)
        check(compose.runOnUiThread { files.access != null && files.access !== grant })
        compose.onNodeWithText("Zeit übernehmen").assertDoesNotExist()
        check(selected().etag == before.etag)
        dav.marker("Preview cleared on lock")
        open()
        dav.click("Tag")
        preview()
        dav.editElsewhere(login, before, mapOf("SUMMARY" to "Other client"))
        val changed = selected()
        check(changed.etag != before.etag)
        dav.click("Zeit übernehmen")
        dav.shown(hasText("Andernorts geändert.", substring = true))
        dav.click("Neu abrufen")
        dav.shown(meeting("09:00", "10:30", "Other client"))
        check(selected().etag == changed.etag)
        dav.marker("Stale time change refused")
    }
}
