package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import java.time.ZoneId

@Composable
internal fun InviteDecision(
    preview: InvitePreview, zone: ZoneId, enabled: Boolean, confirm: (Boolean) -> Unit, dismiss: () -> Unit
) {
    val question = requireNotNull(preview.request)
    val answer = question.answer
    val plan = question.plan
    val change = plan?.change
    val item = question.item
    val separate = answer == null
    var also by remember(question) { mutableStateOf(change?.writes == true && change != MailChange.Remove) }
    val confirmLabel = if (separate) requireNotNull(change).label else "Antwort senden"
    AlertDialog(
        onDismissRequest = dismiss,
        title = { Text(if (answer == null) "Kalender prüfen" else answer.subject + " senden?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (answer != null) {
                    Text("Antwort an " + requireNotNull(question.event?.organizer))
                    Text("Von " + item.account)
                    Text("Nur an diese Adresse. Bitte prüfe, ob du den Absender kennst.")
                }
                Text(item.title, style = MaterialTheme.typography.titleMedium)
                Text(item.display(zone))
                if (item.location.isNotBlank()) Text(item.location)
                if (preview.status.isNotBlank()) Text(preview.status)
                if (change?.writes == true) {
                    HorizontalDivider()
                    Text(requireNotNull(preview.destination).url)
                    val before = plan.before
                    if (before != null) {
                        Text("Bisher im Kalender")
                        Text(before.field("SUMMARY"), style = MaterialTheme.typography.titleMedium)
                        Text(before.field("DTSTART"))
                    }
                    if (answer != null) {
                        Row(Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .toggleable(also, enabled = enabled, role = Role.Checkbox) { also = it },
                            verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = also, onCheckedChange = null)
                            Spacer(Modifier.width(10.dp))
                            Text(change.label)
                        }
                    } else Text("Konto " + item.account)
                    if (separate || also) {
                        Text(if (change == MailChange.Remove) "Diese persönliche Kopie wird entfernt."
                        else "Nur die persönliche Kopie wird gespeichert. Keine Teilnehmerliste und keine Alarme.")
                    }
                }
                if (answer != null && !also) Text("Es wird nur die Antwort versendet.")
            }
        },
        confirmButton = { Button({ confirm(separate || also) }, enabled = enabled) { Text(confirmLabel) } },
        dismissButton = { TextButton(dismiss) { Text("Abbrechen") } }
    )
}

@Composable
internal fun InviteReviewDialog(
    event: Invitation, receipt: InviteReceipt, delivered: Boolean, enabled: Boolean, confirm: () -> Unit, dismiss: () -> Unit
) {
    AlertDialog(onDismissRequest = dismiss,
        title = { Text(if (delivered) "Zustellung geprüft?" else "Nicht zugestellt?") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(receipt.answer.subject + " an " + event.organizer)
                Text("Von " + event.recipient)
                Text(event.title)
                Text("Version " + receipt.sequence + " · Stand " + receipt.stamp)
                Text(if (delivered) "Als zugestellt vermerken. Keine erneute Nachricht."
                    else "Nur freigeben, wenn du sicher bist, dass die Antwort nicht zugestellt wurde. Erneutes Senden kann eine zweite Nachricht auslösen.")
            }
        },
        confirmButton = {
            Button(confirm, enabled = enabled) { Text(if (delivered) "Zustellung bestätigt" else "Erneut freigeben") }
        },
        dismissButton = { TextButton(dismiss) { Text("Abbrechen") } })
}
