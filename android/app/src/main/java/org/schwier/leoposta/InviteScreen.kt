package org.schwier.leoposta

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.launch
import java.time.ZoneId

@Composable
internal fun MailCalendarCard(
    session: UiSession, account: Account, parsed: ParsedMail, letter: Letter, access: DavAccess?
) {
    val offers = parsed.offers ?: return
    if (access == null || !offers.matches(account, session.folder, letter)) return
    key(offers, account, access) {
        val current = {
            val selected = session.selected
            session.page == Page.Reader && session.account == account && session.parsed === parsed &&
                selected != null && offers.matches(account, session.folder, selected)
        }
        InviteScreen(offers, account, access, !session.busy && !session.sending && !session.moving, current)
    }
}

@Composable
private fun InviteScreen(
    offers: MailOffers, account: Account, access: DavAccess, ready: Boolean, current: () -> Boolean
) {
    val context = LocalContext.current.applicationContext
    val client = viewModel<DavClient>()
    val work = viewModel<InviteWork>()
    val scope = rememberCoroutineScope()
    val zone = remember { ZoneId.systemDefault() }
    val event = offers.invitation
    val items = remember(offers) {
        if (event != null) listOfNotNull(runCatching { MailEvent.of(event) }.getOrNull())
        else offers.appointments.mapNotNull { runCatching { MailEvent.of(it, account.email) }.getOrNull() }
    }
    if (items.isEmpty()) return
    val reader = remember { InviteReader(context, account, event, offers.origin, access, client) }
    var state by remember { mutableStateOf<InvitePanel?>(null) }
    var preview by remember { mutableStateOf<InvitePreview?>(null) }
    var review by remember { mutableStateOf<Boolean?>(null) }
    var feedback by remember { mutableStateOf("") }
    var unavailable by remember { mutableStateOf(false) }
    var refresh by remember { mutableIntStateOf(0) }

    LaunchedEffect(work.running, refresh) {
        if (!work.running) {
            try {
                val result = reader.load()
                if (current()) state = result
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (current()) state = InvitePanel(null, null, true, true)
            }
        }
    }

    val panel = state
    val receipt = panel?.receipt
    val enabled = panel != null && ready && !work.running && !unavailable
    fun run(failure: String, action: suspend () -> Unit) {
        if (!enabled || work.running || !current()) return
        feedback = ""
        scope.launch(start = CoroutineStart.UNDISPATCHED) {
            work.run {
                try {
                    action()
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    if (current()) feedback = failure
                }
            }
        }
    }

    fun prepare(item: MailEvent, answer: InviteAnswer? = null, remove: Boolean = false) {
        if (panel == null || preview != null || review != null) return
        run("Vorschau nicht verfügbar. Bitte erneut prüfen.") {
            val next = reader.preview(panel, item, answer, remove)
            if (current()) {
                if (next.request == null) feedback = next.status else preview = next
            }
        }
    }

    if (event == null && panel?.login == null) return
    val responsive = enabled && preview == null && review == null
    OutlinedCard(Modifier.fillMaxWidth()) {
        Column(Modifier.fillMaxWidth().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(when {
                event == null -> "Terminvorschlag"
                event.cancelled -> "Termin abgesagt"
                event.canRespond -> "Einladung"
                else -> "Kalendertermin"
            }, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
            for ((index, item) in items.withIndex()) {
                if (index != 0) HorizontalDivider()
                Text(item.title, style = MaterialTheme.typography.titleMedium)
                Text(item.display(zone))
                if (item.location.isNotBlank()) Text(item.location)
                if (event != null) {
                    if (event.organizer != null) Text("Organisiert von " + event.organizer)
                    if (!event.cancelled) DavJoin(event.document)
                    if (event.canRespond) {
                        if (panel?.historyFailed == true) Text("Versandverlauf nicht lesbar. Antworten bleiben gesperrt.")
                        if (receipt != null) {
                            when (receipt.status) {
                                InviteStatus.Pending -> {
                                    Text("Versand der Antwort unklar")
                                    Text("Bitte vor einer weiteren Antwort die Zustellung der " + receipt.answer.subject +
                                        " für Version " + receipt.sequence + " prüfen.")
                                    if (receipt.matches(event)) {
                                        OutlinedButton({ review = true }, enabled = responsive) { Text("Als zugestellt bestätigen") }
                                        TextButton({ review = false }, enabled = responsive) { Text("Nicht zugestellt") }
                                    } else Text("Bitte die ursprüngliche Einladung mit Stand " + receipt.stamp + " öffnen.")
                                }
                                InviteStatus.Sent, InviteStatus.Unfiled -> {
                                    Text(receipt.answer.subject + " gesendet")
                                    if (!receipt.matches(event))
                                        Text("Die Antwort betrifft eine andere Fassung · Version " + receipt.sequence + " · " + receipt.stamp)
                                    if (receipt.status == InviteStatus.Unfiled) Text("Kopie in Gesendet nicht bestätigt. Bitte nicht erneut senden.")
                                }
                            }
                        }
                        InviteAnswer.entries.forEach { reply ->
                            OutlinedButton({ prepare(item, reply, reply == InviteAnswer.DECLINED) },
                                enabled = responsive && panel?.historyFailed == false && receipt?.allows(event, reply) != false,
                                modifier = Modifier.fillMaxWidth()) { Text(reply.label) }
                        }
                    }
                }
                if (panel?.login != null && !item.cancelled) {
                    OutlinedButton({ prepare(item) }, enabled = responsive) { Text("Zum Kalender hinzufügen") }
                }
                if (panel?.login != null && item.replaceable && (item.cancelled ||
                    receipt?.answer == InviteAnswer.DECLINED && receipt.status != InviteStatus.Pending)) {
                    TextButton({ prepare(item, remove = true) }, enabled = responsive) { Text("Entfernen prüfen") }
                }
            }
            if (panel == null || work.running) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (panel != null && panel.login == null && event != null && !panel.calendarFailed)
                Text("Für Kalendereinträge bitte CalDAV unter Kalender & Kontakte einrichten.")
            if (panel?.calendarFailed == true) Text("Kalenderzugang nicht lesbar.")
            if (feedback.isNotBlank()) Text(feedback)
            if (panel?.calendarFailed == true || panel?.historyFailed == true)
                TextButton({ refresh++ }, enabled = responsive) { Text("Erneut prüfen") }
        }
    }

    preview?.let { question ->
        InviteDecision(question, zone, enabled, { calendar ->
            if (preview === question) {
                preview = null
                run("Vorgang nicht bestätigt. Bitte Versand und Kalender prüfen.") {
                    try {
                        val result = reader.approve(question, calendar)
                        if (current()) {
                            unavailable = result == InviteResult.Unavailable
                            feedback = result.description
                        }
                    } finally {
                        if (current() && question.request?.answer != null) {
                            state = null
                            refresh++
                        }
                    }
                }
            }
        }, { preview = null })
    }
    val delivered = review
    if (delivered != null && event != null && receipt?.status == InviteStatus.Pending && receipt.matches(event)) {
        InviteReviewDialog(event, receipt, delivered, enabled, {
            if (review == delivered) {
                review = null
                run("Versandverlauf konnte nicht aktualisiert werden.") {
                    reader.review(receipt, delivered)
                    if (current()) {
                        state = null
                        refresh++
                    }
                }
            }
        }, { review = null })
    }
}
