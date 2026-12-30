package org.schwier.leoposta

import android.Manifest
import android.app.KeyguardManager
import android.content.Intent
import android.content.pm.PackageManager
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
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

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        setContent {
            val session = androidx.lifecycle.viewmodel.compose.viewModel<UiSession>()
            DocumentPickers(session, session.account?.let { accounts?.contains(it) } == true)
            PgpImports(session, session.account?.let { accounts?.contains(it) } == true)
            AccountPickers(accounts != null)
            SmimePickers(accounts != null)
            val current = accounts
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
                Leoposta(current, { a -> update(current.filterNot { it.email == a.email } + a) },
                    { a -> update(current - a) }, monitoring, ::toggle)
            }
        }
    }

    override fun onStart() {
        super.onStart()
        unlock()
    }

    override fun onResume() {
        super.onResume()
        monitoring = Vault.monitoring(this)
    }

    override fun onStop() {
        accounts = null
        prompt?.cancel()
        prompt = null
        loading?.cancel()
        super.onStop()
    }

    @Suppress("DEPRECATION")
    private fun unlock() {
        if (prompt != null || loading?.isActive == true || writing) return
        if (!getSystemService(KeyguardManager::class.java).isDeviceSecure) {
            status = "Gerätesperre einrichten und erneut versuchen"
            return
        }
        val signal = CancellationSignal()
        prompt = signal
        BiometricPrompt.Builder(this).setTitle("Leoposta entsperren")
            .setDeviceCredentialAllowed(true).build()
            .authenticate(signal, mainExecutor, object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationError(code: Int, message: CharSequence) {
                    if (prompt === signal) prompt = null
                }
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    if (prompt !== signal) return
                    prompt = null
                    loading = lifecycleScope.launch {
                        try {
                            accounts = withContext(Dispatchers.IO) {
                                runCatching { Snooze.schedule(applicationContext) }
                                Vault.accounts(applicationContext)
                            }
                            if (monitoring && !accounts.isNullOrEmpty()) monitor(true)
                        } catch (e: CancellationException) {
                            throw e
                        } catch (_: Exception) {
                            status = "Konten nicht lesbar · Erneut versuchen"
                        }
                    }
                }
            })
    }

    private fun notice(text: String) = Toast.makeText(this, text, Toast.LENGTH_LONG).show()

    private fun update(next: List<Account>) {
        if (writing) return
        writing = true
        lifecycleScope.launch {
            try {
                val removed = accounts.orEmpty() - next.toSet()
                withContext(Dispatchers.IO) {
                    Outbox.replaceAccounts(applicationContext, next)
                    removed.forEach { a ->
                        PgpKeys(applicationContext).delete(a)
                        SmimeKeys(applicationContext).delete(a)
                        MonitorPlan.remove(applicationContext, a)
                        Outbox.remove(applicationContext, a)
                        Offline(applicationContext).remove(a)
                        OfflineFlags(applicationContext).remove(a)
                        MailRules.remove(applicationContext, a)
                        DraftStore(applicationContext).delete(a)
                        DraftStore(applicationContext).deleteSignature(a)
                        DraftStore(applicationContext, "senders").delete(a)
                        Snooze.remove(applicationContext, a)
                        Dav.remove(applicationContext, a, false)
                        Dav.remove(applicationContext, a, true)
                    }
                }
                if (accounts != null) accounts = next
                if (monitoring) monitor(next.isNotEmpty())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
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

    private fun monitor(enable: Boolean) {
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
            MonitorPlan.cancel(this)
            Vault.setMonitoring(this, false)
            notice("Mailüberwachung konnte nicht geändert werden.")
        }
    }
}
