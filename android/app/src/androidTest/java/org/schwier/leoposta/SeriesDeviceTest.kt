package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.test.platform.app.InstrumentationRegistry
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Locale
import org.json.JSONObject
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class SeriesDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var data: JSONObject
    private lateinit var login: DavLogin
    private val wire = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss", Locale.ROOT)
    private val display = DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss", Locale.ROOT)

    @Test fun editAndConfirmCompleteSeries() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated series runner", args.containsKey("seriesRun"))
        dav = DeviceDav(compose, "series")
        val owner = "series-" + dav.run
        val account = Account("$owner@example.test", "pass", "localhost", "localhost", 1, 1)
        val encoded = requireNotNull(args.getString("seriesData"))
        require(encoded.length <= 8192)
        data = JSONObject(Base64.getUrlDecoder().decode(encoded).decodeToString(throwOnInvalidSequence = true))
        check(data.getInt("version") == 1 && data.getString("slug") == "schedule")
        val phase = requireNotNull(args.getString("seriesPhase"))
        require(phase == "edit" || phase == "delete")
        login = DavLogin("https://localhost:19967/$owner/schedule/", owner, "pass")
        dav.launch(account, login, DavKind.Event) {
            dav.foldersFromInbox()
            dav.click("Kalender & Kontakte")
            dav.click("Kalender")
            dav.shown(hasText("3 Einträge"))
            dav.click("Kalenderansicht")
            val simple = data.getJSONObject("simple")
            val master = data.getJSONObject("master")
            val changed = data.getJSONObject("changed")
            val other = data.getJSONObject("override")
            val renamed = master.getString("renamed")
            val focus = LocalDate.parse(master.getString("focus"))
            val short = LocalDate.parse(simple.getString("focus"))
            val previous = resources()
            check(previous.keys == listOf(simple, master, data.getJSONObject("control")).map { it.getString("uid") }.toSet())
            val before = previous.mapValues { Dav.strong(it.value.etag) }
            val mainId = master.getString("uid")
            val simpleId = simple.getString("uid")
            jump(if (phase == "edit") short else focus)
            count(if (phase == "edit") short else focus, 1)
            dav.click("Tag")
            if (phase == "edit") {
                edit(simple, short, simple.getString("nextStart"), simple.getString("nextEnd"), simple.getString("title"))
                val afterSimple = resources().mapValues { Dav.strong(it.value.etag) }
                check(afterSimple.keys == before.keys && afterSimple[simpleId] != before[simpleId])
                check(afterSimple - simpleId == before - simpleId)
                jump(focus)
                edit(master, focus, changed.getString("start"), changed.getString("end"), renamed)
                val updated = resources().mapValues { Dav.strong(it.value.etag) }
                check(updated.keys == before.keys && updated[mainId] != before[mainId])
                check(updated - mainId == afterSimple - mainId)
                verifyDays(focus, short, other, renamed)
                jump(focus.minusDays(1))
                event(focus.minusDays(1), other.getString("start"), other.getString("end"), other.getString("title")).performClick()
                remove(renamed, confirm = false)
                event(focus.minusDays(1), other.getString("start"), other.getString("end"), other.getString("title"))
                check(resources().mapValues { Dav.strong(it.value.etag) } == updated)
            } else {
                event(focus, changed.getString("start"), changed.getString("end"), renamed)
                jump(focus.minusDays(1))
                event(focus.minusDays(1), other.getString("start"), other.getString("end"), other.getString("title")).performClick()
                remove(renamed, confirm = true)
                count(focus.minusDays(1), 0)
                for (offset in listOf(-3L, -2L, 0L, 1L)) {
                    jump(focus.plusDays(offset))
                    count(focus.plusDays(offset), 0)
                }
                check(resources().mapValues { Dav.strong(it.value.etag) } == before - mainId)
                verifyOthers(short)
            }
            dav.click("Zur Kalenderliste")
            dav.shown(hasText("Kalenderansicht"))
            dav.click("Abrufen")
            dav.shown(hasText(if (phase == "edit") "3 Einträge" else "2 Einträge"))
        }
        dav.marker("Verified series $phase")
    }

    private fun resources() = dav.client.list(login, DavKind.Event).associateBy { it.document.field("UID") }

    private fun jump(focus: LocalDate) {
        dav.click("Zu Datum")
        val input = hasText("Datum (JJJJ-MM-TT)") and hasSetTextAction()
        dav.shown(input).performTextReplacement(focus.toString())
        dav.click("Anzeigen")
    }

    private fun count(date: LocalDate, size: Int) {
        val label = if (size == 1) "1 Termin" else "$size Termine"
        dav.shown(hasContentDescription("$date · $label"))
    }

    private fun event(day: LocalDate, start: String, end: String, name: String): SemanticsNodeInteraction {
        count(day, 1)
        val begin = LocalDateTime.parse(start, wire).toLocalTime()
        val until = LocalDateTime.parse(end, wire).toLocalTime()
        return dav.shown(hasContentDescription("$day · $begin–$until · $name") and hasClickAction())
    }

    private fun edit(entry: JSONObject, date: LocalDate, start: String, end: String, title: String) {
        event(date, entry.getString("start"), entry.getString("end"), entry.getString("title")).performClick()
        dav.click("Serie bearbeiten")
        dav.shown(hasText("Änderungen betreffen die ganze Serie."))
        fun update(label: String, original: String, revised: String) {
            val field = dav.shown(hasText(label) and hasSetTextAction()).performScrollTo().assertIsEnabled()
            field.assertTextContains(original)
            field.performTextReplacement(revised)
            field.assertTextContains(revised)
        }
        fun time(value: String) = LocalDateTime.parse(value, wire).format(display)
        update("Beginn", time(entry.getString("start")), time(start))
        update("Ende (exklusiv)", time(entry.getString("end")), time(end))
        if (title != entry.getString("title")) update("Titel", entry.getString("title"), title)
        dav.click("Speichern")
        event(date, start, end, title)
    }

    private fun verifyDays(focus: LocalDate, short: LocalDate, other: JSONObject, name: String) {
        val changed = data.getJSONObject("changed")
        for (offset in listOf(-3L, -2L, -1L, 0L, 1L)) {
            val day = focus.plusDays(offset)
            jump(day)
            when (offset) {
                -2L -> count(day, 0)
                -1L -> event(day, other.getString("start"), other.getString("end"), other.getString("title"))
                else -> event(day, changed.getString("start"), changed.getString("end"), name)
            }
        }
        verifyOthers(short)
    }

    private fun verifyOthers(short: LocalDate) {
        val simple = data.getJSONObject("simple")
        for (offset in 0L..2L) {
            val day = short.plusDays(offset)
            jump(day)
            if (offset == 1L) count(day, 0)
            else event(day, simple.getString("nextStart"), simple.getString("nextEnd"), simple.getString("title"))
        }
        val single = data.getJSONObject("control")
        val day = LocalDateTime.parse(single.getString("start"), wire).toLocalDate()
        jump(day)
        event(day, single.getString("start"), single.getString("end"), single.getString("title"))
    }

    private fun remove(title: String, confirm: Boolean) {
        dav.click("Serie löschen")
        dav.shown(hasText("Ganze Serie löschen?"))
        dav.shown(hasText(title) and hasAnyAncestor(isDialog()))
        dav.click(if (confirm) "Löschen" else "Abbrechen")
        compose.waitUntil(180_000) {
            compose.onAllNodes(isDialog()).fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty()
        }
    }
}
