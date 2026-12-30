package org.schwier.leoposta

import android.app.DatePickerDialog
import android.app.TimePickerDialog
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import kotlinx.coroutines.*
import java.text.DateFormat
import java.time.DayOfWeek
import java.time.ZonedDateTime
import java.time.temporal.TemporalAdjusters
import java.util.Date

@Composable
internal fun SnoozeControls(a: Account, folder: String, letter: Letter, enabled: Boolean, done: () -> Unit) {
    val context = LocalContext.current
    val app = context.applicationContext
    val scope = rememberCoroutineScope()
    var record by remember(a, folder, letter.uid) { mutableStateOf<SnoozeRecord?>(null) }
    var choose by remember(a, folder, letter.uid) { mutableStateOf(false) }
    var working by remember(a, folder, letter.uid) { mutableStateOf(false) }
    var notice by remember(a, folder, letter.uid) { mutableStateOf("") }
    val latest by rememberUpdatedState(Triple(a, folder, letter.uid))
    val original = Triple(a, folder, letter.uid)
    val available = enabled && !working
    LaunchedEffect(a, folder, letter.uid) {
        try {
            record = withContext(Dispatchers.IO) { Snooze.current(app, a, folder, letter) }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            notice = "Zeitpunkt konnte nicht geprüft werden."
        }
    }
    fun perform(until: Long?) {
        if (working || latest != original) return
        val id = record?.id
        if (until == null && id == null) return
        if (until != null && until <= System.currentTimeMillis()) {
            notice = "Bitte einen Zeitpunkt in der Zukunft wählen."
            return
        }
        choose = false
        working = true
        notice = ""
        scope.launch {
            try {
                val moved = withContext(Dispatchers.IO) {
                    if (until != null) Snooze.save(app, a, folder, letter.uid, until)
                    else Snooze.wake(app, a, checkNotNull(id))
                }
                if (latest != original) return@launch
                if (moved) done()
                else {
                    record = withContext(Dispatchers.IO) { Snooze.current(app, a, folder, letter) }
                    notice = if (until == null) "Nachricht nicht mehr zurückgestellt." else "Zeitpunkt gespeichert."
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                notice = "Aktion nicht bestätigt. Verbindung, Serverunterstützung und Ordner „Snoozed“ prüfen."
            } finally {
                working = false
            }
        }
    }
    Column {
        if (letter.messageId.isBlank()) {
            Text("Zurückstellen erfordert eine Message-ID.")
            return@Column
        }
        record?.let {
            Text("Zurückgestellt bis " + DateFormat.getDateTimeInstance().format(Date(it.until)))
            if (it.refusals >= 5) Text("Automatische Rückkehr pausiert. Bitte manuell zurückholen.")
        }
        Row {
            TextButton({ choose = true }, enabled = available) {
                Text(if (record == null) "Zurückstellen" else "Zeit ändern")
            }
            if (record != null) TextButton({ perform(null) }, enabled = available) { Text("Jetzt zurückholen") }
        }
        if (working) LinearProgressIndicator(Modifier.fillMaxWidth())
        if (notice.isNotBlank()) Text(notice)
    }
    if (choose) {
        AlertDialog(onDismissRequest = { choose = false },
            title = { Text("Zurückstellen bis …") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Die Nachricht wird nach „Snoozed“ verschoben und kehrt ungelesen zurück. Dieses Gerät verwaltet den Termin. Android kann die Rückkehr verzögern.")
                    TextButton({ perform(System.currentTimeMillis() + 10_800_000L) }) { Text("In drei Stunden") }
                    TextButton({
                        perform(ZonedDateTime.now().plusDays(1).withHour(8).withMinute(0)
                            .withSecond(0).withNano(0).toInstant().toEpochMilli())
                    }) { Text("Morgen um 08:00 Uhr") }
                    TextButton({
                        perform(ZonedDateTime.now().with(TemporalAdjusters.next(DayOfWeek.MONDAY))
                            .withHour(8).withMinute(0).withSecond(0).withNano(0).toInstant().toEpochMilli())
                    }) { Text("Nächsten Montag um 08:00 Uhr") }
                    TextButton({
                        val now = ZonedDateTime.now()
                        DatePickerDialog(context, { _, y, m, d ->
                            TimePickerDialog(context, { _, h, minute ->
                                val chosen = java.time.LocalDateTime.of(y, m + 1, d, h, minute)
                                val zoned = chosen.atZone(now.zone)
                                if (zoned.toLocalDateTime() != chosen) notice = "Diese Ortszeit existiert nicht."
                                else perform(zoned.toInstant().toEpochMilli())
                            }, now.hour, now.minute, true).show()
                        }, now.year, now.monthValue - 1, now.dayOfMonth).show()
                    }) { Text("Datum und Uhrzeit wählen") }
                    if (notice.isNotEmpty()) Text(notice)
                }
            },
            confirmButton = { TextButton({ choose = false }) { Text("Abbrechen") } })
    }
}
