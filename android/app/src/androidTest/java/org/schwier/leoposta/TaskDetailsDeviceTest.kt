package org.schwier.leoposta

import androidx.compose.ui.test.*
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

internal fun taskValidationInEditor() =
    hasText("Aufgabendaten prüfen", substring = true) and hasAnyAncestor(isDialog())

class TaskDetailsDeviceTest {
    @get:Rule val compose = deviceActivityRule()
    private lateinit var dav: DeviceDav
    private lateinit var login: DavLogin

    private fun list() = dav.client.list(login, DavKind.Task)
    private fun task(uid: String) = list().single { it.document.field("UID") == uid }

    private fun waitForList(notice: String) {
        compose.waitUntil(180_000) {
            compose.onAllNodes(hasScrollToIndexAction()).fetchSemanticsNodes(atLeastOneRootRequired = false).size == 1 &&
                compose.onAllNodes(isDialog()).fetchSemanticsNodes(atLeastOneRootRequired = false).isEmpty()
        }
        compose.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
        dav.shown(hasText(notice, substring = true))
    }

    private fun action(label: String) {
        val match = hasContentDescription(label) and hasClickAction() and isEnabled()
        compose.davRow(match).performClick()
    }

    private fun fill(label: String, value: String) {
        dav.shown(hasText(label) and hasSetTextAction()).performTextReplacement(value)
    }

    @Test fun liveTaskEditsFromTheUnlockedActivity() {
        assumeTrue("Requires the isolated task runner", InstrumentationRegistry.getArguments().containsKey("taskRun"))
        dav = DeviceDav(compose, "task")
        val owner = "tasks-" + dav.run
        val account = Account("$owner@example.test", "pass", "localhost", "localhost", 1, 1)
        login = DavLogin("https://localhost:19989/$owner/garden/", owner, "pass")
        dav.launch(account, login, DavKind.Task) {
            dav.shown(hasContentDescription("Konten und Ordner")).performClick()
            dav.click("Kalender & Kontakte")
            dav.click("Aufgaben")
            waitForList("6 Einträge")
            action("Imported bearbeiten")
            fill("Notizen", "After")
            dav.click("Speichern")
            waitForList("Aufgabe gespeichert")
            val imported = task("legacy").document
            check(imported.field("DESCRIPTION") == "After")
            check(taskDone(imported) && imported.field("STATUS") == "NEEDS-ACTION")
            check(imported.field("COMPLETED") == "20260201T160000Z" && imported.field("PERCENT-COMPLETE") == "100")
            dav.marker("Note preserved completion")
            dav.editElsewhere(login, task("resting"), mapOf("DESCRIPTION" to "Keep this step"))
            check(task("fill-pot").document.field("STATUS") == "COMPLETED")
            action("Water plants abhaken")
            waitForList("Nächste Fälligkeit")
            dav.shown(hasText("1 Schritt nicht bestätigt", substring = true))
            dav.click("Kontakte")
            dav.click("Aufgaben")
            waitForList("6 Einträge")
            dav.shown(hasText("Ergebnis prüfen", substring = true))
            val disabled = hasContentDescription("Water plants abhaken") and isNotEnabled()
            compose.davRow(disabled).assertIsNotEnabled()
            compose.onNode(hasScrollToIndexAction()).performScrollToIndex(0)
            dav.click("Ergebnis geprüft")
            val refused = task("resting").document
            check(taskDone(refused) && refused.field("DESCRIPTION") == "Keep this step")
            dav.marker("Partial result retained")
            val parent = task("plant-care").document
            check(parent.field("DTSTART") == "2026-02-09" && parent.field("DUE") == "2026-02-10")
            check(parent.field("RRULE") == "FREQ=WEEKLY;COUNT=3" && parent.field("SEQUENCE") == "8")
            check(parent.field("STATUS") == "NEEDS-ACTION" && taskReminder(parent) == "15")
            check(task("fill-pot").document.field("STATUS") == "NEEDS-ACTION")
            dav.marker("Weekly occurrence advanced")

            action("Water plants bearbeiten")
            val reminder = "Erinnerung in Minuten vor Fälligkeit"
            dav.shown(hasText(reminder) and hasText("15") and hasSetTextAction())
            fill(reminder, "-1")
            dav.click("Speichern")
            dav.shown(taskValidationInEditor())
            dav.shown(hasText(reminder) and hasText("-1") and hasSetTextAction() and hasAnyAncestor(isDialog()))
            check(taskReminder(task("plant-care").document) == "15")
            fill(reminder, "30")
            dav.click("Speichern")
            waitForList("Aufgabe gespeichert")
            action("Schritt zu Water plants hinzufügen")
            dav.shown(hasText("Neuer Schritt"))
            fill("Aufgabe", "Check soil")
            dav.click("Speichern")
            waitForList("Aufgabe gespeichert")
            val rows = list()
            val active = rows.single { it.document.field("UID") == "plant-care" }
            check(TaskSteps(rows).children(active).map { it.document.field("SUMMARY") }.toSet() ==
                setOf("Check soil", "Fill pot", "Rest for today"))
            check(taskReminder(active.document) == "30")
            dav.marker("Step and reminder saved")

            action("Water plants bearbeiten")
            fill("Notizen", "Phone version")
            dav.editElsewhere(login, active, mapOf("DESCRIPTION" to "Server version"))
            dav.click("Speichern")
            waitForList("Andernorts geändert")
            check(task("plant-care").document.field("DESCRIPTION") == "Server version")
            dav.click("Abrufen")
            waitForList("7 Einträge")
            dav.marker("Stale task edit refused")

            action("Discard parent löschen")
            dav.shown(hasText("Aufgabe und 1 Schritt löschen?"))
            dav.click("Abbrechen")
            check(list().size == 7)
            action("Discard parent löschen")
            dav.shown(hasText("Aufgabe und 1 Schritt löschen?"))
            dav.shown(hasText("Löschen") and hasClickAction() and isEnabled() and hasAnyAncestor(isDialog())).performClick()
            waitForList("Aufgabe gelöscht")
            val kept = list()
            check(kept.size == 5 && kept.none { it.document.field("UID").startsWith("delete-") })
            dav.marker("Parent and direct step deleted")
        }
    }
}
