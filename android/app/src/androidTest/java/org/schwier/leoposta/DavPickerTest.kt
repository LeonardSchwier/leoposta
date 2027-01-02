package org.schwier.leoposta

import android.accessibilityservice.AccessibilityService
import android.app.Instrumentation
import android.app.UiAutomation
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.ui.test.*
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import androidx.test.core.app.ActivityScenario
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test

class DavPickerTest {
    @get:Rule val compose = deviceActivityRule()

    @Test fun cancelSystemPickerAfterRecreation() {
        val args = InstrumentationRegistry.getArguments()
        assumeTrue("Requires the isolated Android document runner", args.containsKey("pickerRun"))
        val run = requireNotNull(args.getString("pickerRun"))
        require(run.matches(Regex("[a-f0-9]{16}")))
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        val context = instrumentation.targetContext
        check(Build.VERSION.SDK_INT == 29 && Build.HARDWARE in setOf("ranchu", "goldfish"))
        check(Vault.accounts(context).isEmpty() && !Vault.monitoring(context))
        val account = Account("picker-$run@example.test", "pass", "localhost", "localhost")
        val login = DavLogin("https://localhost:19995/picker-$run/", "reader", "pass")
        val monitor = instrumentation.addMonitor(ComponentActivity::class.java.name, null, false)
        try {
            Vault.replace(context, listOf(account))
            verifyAddress(account, login, existing = false)
            check(Dav.load(context, account, DavKind.Contact) == null)
            val original = login.copy(url = login.url.dropLast(1))
            Dav.save(context, account, DavKind.Contact, original)
            verifyAddress(account, login, existing = true)
            check(Dav.load(context, account, DavKind.Contact) == login)
            ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
                val first = install(scenario, account, login)
                click("VCF-Datei")
                click("VCF importieren")
                val ui = instrumentation.uiAutomation
                compose.waitUntil(120_000) { showingPicker(ui) && scenario.state == Lifecycle.State.CREATED }
                instrumentation.runOnMainSync { first.recreate() }
                compose.waitUntil(120_000) {
                    compose.runOnUiThread {
                        val next = monitor.lastActivity as? ComponentActivity
                        next != null && next !== first && next.lifecycle.currentState == Lifecycle.State.CREATED
                    }
                }
                val next = install(scenario, account, login)
                check(first !== next && showingPicker(ui))
                check(ui.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK))
                compose.waitUntil(180_000) {
                    compose.onAllNodes(hasText("Dateiauswahl abgebrochen.")).fetchSemanticsNodes().isNotEmpty()
                }
                compose.onNodeWithText("VCF importieren").assertIsEnabled()
                compose.onNodeWithText("Auswahl importieren").assertDoesNotExist()
                click("Zurück")
                compose.waitUntil(90_000) { compose.onNodeWithText("VCF-Datei").isDisplayed() }
            }
        } finally {
            instrumentation.removeMonitor(monitor)
            if (Vault.accounts(context).singleOrNull() == account) {
                Dav.remove(context, account, DavKind.Contact)
                Vault.replace(context, emptyList())
            }
        }
        instrumentation.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\nDocument picker returned $run\n")
        })
    }

    private fun verifyAddress(account: Account, login: DavLogin, existing: Boolean) {
        ActivityScenario.launch(ComponentActivity::class.java).use { scenario ->
            lateinit var files: DavFileSession
            scenario.onActivity { activity ->
                files = androidx.lifecycle.ViewModelProvider(activity)[DavFileSession::class.java]
                check(files.access == null)
                files.unlocked()
                check(files.access != null)
                activity.setContent {
                    MaterialTheme { DavScreen(account, {}) { error("Unexpected recipient") } }
                }
            }
            if (existing) {
                click("Sammlungsadresse prüfen")
            } else {
                fill("Server- oder Sammlungs-URL", login.url.dropLast(1))
                fill("DAV-Benutzername", login.user)
                fill("DAV-Passwort", login.password)
                click("Direkt verbinden")
            }
            val title = hasText("DAV-Zugang speichern und verbinden?")
            compose.waitUntil(120_000) { compose.onAllNodes(title).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(login.url, substring = true).assertIsDisplayed()
            click("Abbrechen")
            compose.waitUntil(120_000) { compose.onAllNodes(title).fetchSemanticsNodes().isEmpty() }
            if (existing) {
                val context = InstrumentationRegistry.getInstrumentation().targetContext
                check(Dav.load(context, account, DavKind.Contact) == login.copy(url = login.url.dropLast(1)))
                compose.onNodeWithText("Neu").assertIsNotEnabled()
                compose.onNodeWithText("Aus E-Mails hinzufügen").assertIsNotEnabled()
                compose.onNodeWithText("VCF-Datei").assertIsNotEnabled()
                compose.onNodeWithText("Abrufen").assertIsEnabled()
                click("Sammlungsadresse prüfen")
                click("Verbinden")
                compose.waitUntil(180_000) {
                    compose.onAllNodes(hasText("VCF-Datei") and isEnabled()).fetchSemanticsNodes().isNotEmpty()
                }
                compose.onNodeWithText("Neu").assertIsEnabled()
                compose.onNodeWithText("Sammlungsadresse prüfen").assertDoesNotExist()
                compose.runOnIdle { files.lock() }
                compose.onNodeWithText("Neu").assertIsNotEnabled()
                compose.onNodeWithText("Aus E-Mails hinzufügen").assertIsNotEnabled()
                compose.onNodeWithText("VCF-Datei").assertIsNotEnabled()
                compose.onNodeWithText("Abrufen").assertIsEnabled()
                check(files.access == null)
            }
        }
    }

    private fun fill(label: String, value: String) {
        val field = hasText(label) and hasSetTextAction()
        compose.waitUntil(120_000) { compose.onAllNodes(field).fetchSemanticsNodes().isNotEmpty() }
        compose.onNode(field).performScrollTo().performTextReplacement(value)
    }

    private fun install(scenario: ActivityScenario<ComponentActivity>, account: Account, login: DavLogin): ComponentActivity {
        lateinit var installed: ComponentActivity
        scenario.onActivity { activity ->
            installed = activity
            androidx.lifecycle.ViewModelProvider(activity)[DavFileSession::class.java].unlocked()
            activity.setContent {
                val files = viewModel<DavFileSession>()
                DavFilePickers(files)
                MaterialTheme {
                    val target = files.target
                    if (target == null) DavFileButton(account, DavKind.Contact, login, files, true)
                    else DavFileScreen(account, target, files, onClose = { files.close(target) })
                }
            }
        }
        return installed
    }

    private fun showingPicker(ui: UiAutomation) =
        ui.rootInActiveWindow?.packageName?.toString() == "com.android.documentsui"

    private fun click(text: String) {
        compose.waitUntil(180_000) {
            compose.onAllNodes(hasText(text) and isEnabled()).fetchSemanticsNodes().isNotEmpty()
        }
        val button = compose.onNodeWithText(text)
        if (!button.isDisplayed()) button.performScrollTo()
        button.assertIsEnabled().performClick()
    }
}
