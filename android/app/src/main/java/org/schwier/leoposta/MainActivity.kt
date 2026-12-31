package org.schwier.leoposta

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.view.KeyEvent
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.viewModels
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.*

class MainActivity : ComponentActivity() {
    private var accounts by mutableStateOf<List<Account>?>(null)
    private var monitoring by mutableStateOf(false)
    private var status by mutableStateOf("Entsperren")
    private var prompt: CancellationSignal? = null
    private var loading: Job? = null
    private var writing by mutableStateOf(false)
    private val service get() = Intent(this, MailMonitor::class.java)
    private val permission = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        if (it && !accounts.isNullOrEmpty()) monitor(true) else notice("Benachrichtigungen sind deaktiviert.")
    }

    private val request by viewModels<UnlockRequest>()
    private val imports by viewModels<AccountImportState>()
    private val alerts by viewModels<AlertLaunch>()
    private val files by viewModels<DavFileSession>()
    private val contacts by viewModels<ContactEditSession>()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState == null) alerts.capture(intent.action, intent.identifier)
        enableEdgeToEdge()
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setContent {
            val session = androidx.lifecycle.viewmodel.compose.viewModel<UiSession>()
            DocumentPickers(session, session.account?.let { accounts?.contains(it) } == true)
            PgpImports(session, session.account?.let { accounts?.contains(it) } == true)
            AccountPickers(accounts != null)
            DavFilePickers(files)
            ContactPhotoPicker(contacts)
            SmimePickers(accounts != null)
            val current = accounts
            AccountColorWarning(imports, current != null && !writing)
            if (current == null || writing) {
                MaterialTheme {
                    Surface(Modifier.fillMaxSize()) {
                        Box(contentAlignment = Alignment.Center) {
                            if (writing) CircularProgressIndicator()
                            else Button(onClick = ::unlock) { Text(status) }
                        }
                    }
                }
            } else {
                Leoposta(current, { addition -> update(current + addition.account, addition) },
                    { a -> update(current - a) }, monitoring, ::toggle, alerts)
            }
        }
    }

    internal val mailInput = MailInputFocus()
    internal var mailKeys: ((KeyEvent) -> Boolean)? = null

    internal fun handleMailKey(event: KeyEvent): Boolean =
        accounts != null && !writing && hasWindowFocus() && lifecycle.currentState == Lifecycle.State.RESUMED &&
            !mailInput.typingSecret && mailKeys?.invoke(event) == true

    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean =
        handleMailKey(event) || super.onKeyDown(keyCode, event)

    override fun onKeyShortcut(keyCode: Int, event: KeyEvent): Boolean =
        handleMailKey(event) || super.onKeyShortcut(keyCode, event)

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        if (intent.action != AlertLaunch.ACTION || intent.identifier != alerts.ticket) cancelAlert()
        alerts.capture(intent.action, intent.identifier)
    }

    private fun cancelAlert() {
        val app = applicationContext
        alerts.cancelAndDismiss { MailAlerts.dismiss(app, it) }
    }

    override fun onResume() {
        super.onResume()
        monitoring = Vault.monitoring(this)
        if (monitoring && !allowedMail()) monitor(false)
        if (request.resume()) unlock()
    }

    override fun onStop() {
        if (request.pending == null && !isChangingConfigurations) cancelAlert()
        files.lock()
        contacts.lock()
        accounts = null
        request.stop()
        prompt?.cancel()
        prompt = null
        loading?.cancel()
        super.onStop()
    }

    private fun unlock() {
        if (accounts != null || prompt != null || loading?.isActive == true || writing) return
        val lock = getSystemService(KeyguardManager::class.java)
        if (!lock.isDeviceSecure) {
            cancelAlert()
            status = "Gerätesperre einrichten und erneut versuchen"
            return
        }
        status = "Entsperren"
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            confirmDeviceCredential(lock)
            return
        }
        val signal = CancellationSignal()
        prompt = signal
        try {
            BiometricPrompt.Builder(this).setTitle("Leoposta entsperren")
                .setAllowedAuthenticators(Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL)
                .build().authenticate(signal, mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationError(code: Int, message: CharSequence) {
                        if (prompt === signal) {
                            prompt = null
                            cancelAlert()
                        }
                    }
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        if (prompt !== signal) return
                        prompt = null
                        if (lock.isDeviceSecure) loadAccounts() else cancelAlert()
                    }
                })
        } catch (_: RuntimeException) {
            prompt = null
            cancelAlert()
            status = "Entsperren fehlgeschlagen · Erneut versuchen"
        }
    }

    @Suppress("DEPRECATION")
    private fun confirmDeviceCredential(lock: KeyguardManager) {
        val code = request.begin() ?: return
        val launched = try {
            val intent = lock.createConfirmDeviceCredentialIntent("Leoposta entsperren", null)
            if (intent != null) startActivityForResult(intent, code)
            intent != null
        } catch (_: RuntimeException) {
            false
        }
        if (launched) return
        request.finish(code, confirmed = false, secure = false)
        cancelAlert()
        status = "Entsperren fehlgeschlagen · Erneut versuchen"
    }

    @Deprecated("Only the Android 10 device credential flow uses platform request codes")
    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R || request.pending != requestCode) {
            super.onActivityResult(requestCode, resultCode, data)
            return
        }
        val secure = getSystemService(KeyguardManager::class.java).isDeviceSecure
        if (request.finish(requestCode, resultCode == Activity.RESULT_OK, secure)) loadAccounts() else cancelAlert()
    }

    private fun loadAccounts() {
        loading = lifecycleScope.launch {
            try {
                accounts = withContext(Dispatchers.IO) {
                    runCatching { Snooze.schedule(applicationContext) }
                    Vault.accounts(applicationContext)
                }
                files.unlocked()
                contacts.unlocked()
                monitoring = Vault.monitoring(this@MainActivity)
                if (monitoring && !accounts.isNullOrEmpty()) monitor(true)
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                cancelAlert()
                status = "Konten nicht lesbar · Erneut versuchen"
            }
        }
    }

    private fun notice(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    private fun update(next: List<Account>, addition: AccountAddition? = null) {
        if (writing) return
        if (addition != null && accounts.orEmpty().any { it.email.equals(addition.account.email, true) }) {
            notice("Dieses Konto ist bereits eingerichtet.")
            return
        }
        writing = true
        lifecycleScope.launch {
            try {
                val removed = accounts.orEmpty() - next.toSet()
                val importState = imports
                withContext(Dispatchers.IO) {
                    Outbox.replaceAccounts(applicationContext, next)
                    removed.forEach { a ->
                        PgpKeys(applicationContext).delete(a)
                        SmimeKeys(applicationContext).delete(a)
                        MonitorPlan.remove(applicationContext, a)
                        Outbox.remove(applicationContext, a)
                        Offline(applicationContext).removeAccount(a)
                        OfflineFlags(applicationContext).remove(a)
                        MailRules.remove(applicationContext, a)
                        DraftStore(applicationContext).delete(a)
                        DraftStore(applicationContext).deleteSignature(a)
                        DraftStore(applicationContext).deleteReplies(a)
                        DraftStore(applicationContext).setColor(a, null)
                        DraftStore(applicationContext, "senders").delete(a)
                        Snooze.remove(applicationContext, a)
                        Dav.remove(applicationContext, a, false)
                        Dav.remove(applicationContext, a, true)
                    }
                    importState.saveColor(addition) { account, color ->
                        DraftStore(applicationContext).setColor(account, color)
                    }
                }
                if (accounts != null) accounts = next
                if (monitoring) monitor(next.isNotEmpty())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                files.lock()
                contacts.lock()
                accounts = null
                notice("Speichern fehlgeschlagen. Konten erneut laden.")
            } finally {
                writing = false
            }
        }
    }

    private fun toggle() {
        if (monitoring) monitor(false)
        else if (Build.VERSION.SDK_INT >= 33 &&
            checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
        else monitor(true)
    }

    private fun monitor(requested: Boolean) {
        val enable = requested && allowedMail()
        if (requested && !enable) notice("Benachrichtigungen in den Einstellungen zulassen.")
        Vault.setMonitoring(this, enable)
        try {
            if (enable) {
                MonitorPlan.schedule(this)
                try {
                    startForegroundService(service)
                } catch (_: IllegalStateException) {
                    notice("Hintergrunddienst gesperrt. E-Mails werden regelmäßig geprüft.")
                }
            } else {
                MonitorPlan.cancel(this)
                stopService(service)
            }
            monitoring = enable
        } catch (_: RuntimeException) {
            monitoring = false
            Vault.setMonitoring(this, false)
            MonitorPlan.cancel(this)
            notice("Mailüberwachung konnte nicht geändert werden.")
        }
    }
}
