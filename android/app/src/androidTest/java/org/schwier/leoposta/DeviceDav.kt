package org.schwier.leoposta

import android.app.Instrumentation
import android.app.UiAutomation
import android.content.Intent
import android.os.Bundle
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.test.platform.app.InstrumentationRegistry
import javax.net.ssl.SSLContext
import okhttp3.OkHttpClient

internal class DeviceDav(
    private val compose: ComposeTestRule, prefix: String, listener: okhttp3.EventListener? = null,
    interceptor: okhttp3.Interceptor? = null
) {
    val device = DeviceCredential(compose)
    private val args = InstrumentationRegistry.getArguments()
    val run = requireNotNull(args.getString(prefix + "Run")).also { require(it.matches(Regex("[a-f0-9]{16}"))) }
    val pin = requireNotNull(args.getString(prefix + "Pin")).also { require(it.matches(Regex("[0-9]{6}"))) }
    private val inst = InstrumentationRegistry.getInstrumentation()
    val context = inst.targetContext
    val ui: UiAutomation get() = inst.uiAutomation
    private val trust = device.loopbackTrust(requireNotNull(args.getString(prefix + "Cert")))
    val tls: SSLContext = SSLContext.getInstance("TLS").apply { init(null, arrayOf(trust), null) }
    val client = DavClient {
        OkHttpClient.Builder().sslSocketFactory(tls.socketFactory, trust).apply {
            if (listener != null) eventListener(listener)
            if (interceptor != null) addInterceptor(interceptor)
        }
    }

    fun editElsewhere(login: DavLogin, row: DavResource, changes: Map<String, String>) {
        Dav.put(login, row.document.kind, row, changes, http = OkHttpClient.Builder().sslSocketFactory(tls.socketFactory, trust))
    }

    fun install(activity: MainActivity) {
        compose.runOnIdle {
            val factory = object : ViewModelProvider.Factory {
                override fun <T : ViewModel> create(modelClass: Class<T>): T {
                    check(modelClass == DavClient::class.java)
                    return requireNotNull(modelClass.cast(client))
                }
            }
            check(ViewModelProvider(activity, factory)[DavClient::class.java] === client)
        }
    }

    fun launch(
        account: Account, login: DavLogin, kind: DavKind, imap: Boolean = false,
        expected: DavLogin = login, checkApp: (MainActivity) -> Unit
    ) {
        device.checkEmulator()
        check(Vault.accounts(context).isEmpty())
        val previous = SSLContext.getDefault()
        val monitor = inst.addMonitor(MainActivity::class.java.name, null, false)
        try {
            if (imap) SSLContext.setDefault(tls)
            Vault.replace(context, listOf(account))
            Dav.save(context, account, kind, login)
            context.startActivity(Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            device.confirmPin(ui, pin, account.email)
            val activity = monitor.lastActivity as MainActivity
            install(activity)
            checkApp(activity)
            check(Vault.accounts(context) == listOf(account) && Dav.load(context, account, kind) == expected)
        } finally {
            if (imap) SSLContext.setDefault(previous)
            try {
                inst.runOnMainSync { monitor.lastActivity?.finish() }
                inst.removeMonitor(monitor)
            } finally {
                if (Vault.accounts(context) == listOf(account)) {
                    Dav.remove(context, account, kind)
                    Offline(context).remove(account)
                    OfflineFlags(context).remove(account)
                    Vault.replace(context, emptyList())
                }
            }
        }
    }

    fun shown(matcher: SemanticsMatcher): SemanticsNodeInteraction {
        compose.waitUntil(180_000) {
            compose.onAllNodes(matcher).fetchSemanticsNodes(atLeastOneRootRequired = false).size == 1
        }
        val node = compose.onNode(matcher)
        if (!node.isDisplayed()) node.performScrollTo()
        return node.assertIsDisplayed()
    }

    fun click(text: String) = shown(hasText(text) and hasClickAction() and !hasSetTextAction() and isEnabled()).performClick()

    fun foldersFromInbox() {
        shown(hasContentDescription("Konten und Ordner")).performClick()
        shown(hasText("Konten & Ordner"))
    }

    fun unlockFolders(account: Account) {
        device.confirmPin(ui, pin, "Konten & Ordner")
        shown(hasText(account.email) and hasClickAction() and hasContentDescription("Aktiv"))
    }

    fun marker(value: String) {
        inst.sendStatus(0, Bundle().apply {
            putString(Instrumentation.REPORT_KEY_STREAMRESULT, "\n$value $run\n")
        })
    }
}
