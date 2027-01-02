package org.schwier.leoposta

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import java.util.Locale

internal class AppLockText(
    val title: String, val body: String, val settings: String, val retry: String, val proceed: String,
    val offTitle: String, val offBody: String, val requireAgain: String, val noSettings: String
)

internal fun appLockText(locale: Locale = Locale.getDefault()): AppLockText =
    if (locale.language == Locale.GERMAN.language) AppLockText(
        title = "Keine Bildschirmsperre",
        body = "Android meldet, dass keine Bildschirmsperre eingerichtet ist. Leoposta kann deshalb beim Start " +
            "nicht danach fragen. Wer das offene Gerät in der Hand hat, kann deine E-Mails lesen und in deinem " +
            "Namen senden.",
        settings = "Sperreinstellungen öffnen",
        retry = "Erneut versuchen",
        proceed = "Ohne App-Sperre fortfahren",
        offTitle = "App-Sperre ist aus",
        offBody = "Leoposta öffnet ohne Abfrage. Sobald Android eine Bildschirmsperre hat, fragt die App wieder danach.",
        requireAgain = "App-Sperre wieder verlangen",
        noSettings = "Die Einstellungen konnten nicht geöffnet werden."
    ) else AppLockText(
        title = "No screen lock",
        body = "Android reports that no screen lock is set up, so Leoposta cannot ask for it when it starts. " +
            "Anyone holding the open device can read your mail and send in your name.",
        settings = "Open lock settings",
        retry = "Try again",
        proceed = "Continue without app lock",
        offTitle = "App lock is off",
        offBody = "Leoposta opens without asking. As soon as Android has a screen lock, the app asks for it again.",
        requireAgain = "Require app lock again",
        noSettings = "Could not open the settings."
    )

internal fun openLockSettings(context: Context): Boolean =
    listOf(Settings.ACTION_SECURITY_SETTINGS, Settings.ACTION_SETTINGS).any {
        try {
            context.startActivity(Intent(it))
            true
        } catch (_: ActivityNotFoundException) {
            false
        } catch (_: SecurityException) {
            false
        }
    }

@Composable
internal fun NoLockScreen(text: AppLockText, settings: () -> Unit, retry: () -> Unit, proceed: () -> Unit) {
    Column(
        Modifier.fillMaxSize().safeDrawingPadding().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        Text(text.title, style = MaterialTheme.typography.headlineSmall)
        Text(text.body)
        Button(settings, Modifier.fillMaxWidth()) { Text(text.settings) }
        OutlinedButton(retry, Modifier.fillMaxWidth()) { Text(text.retry) }
        TextButton(proceed, Modifier.fillMaxWidth()) { Text(text.proceed) }
    }
}

@Composable
internal fun AppLockOff(text: AppLockText, requireAgain: () -> Unit) {
    Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp)) {
        Text(text.offTitle, style = MaterialTheme.typography.titleMedium)
        Text(text.offBody, style = MaterialTheme.typography.bodyMedium)
        TextButton(requireAgain) { Text(text.requireAgain) }
    }
}
