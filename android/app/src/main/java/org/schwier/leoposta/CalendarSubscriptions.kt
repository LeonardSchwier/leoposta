package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import kotlinx.coroutines.*
import okhttp3.HttpUrl

private fun CalendarSource.month(): LocalDate =
    Instant.ofEpochMilli(clock()).atZone(ZoneId.systemDefault()).toLocalDate().withDayOfMonth(1)

private class SubscriptionState(
    private val store: DavSubscriptions,
    private val source: CalendarSource,
    private val scope: CoroutineScope
) {
    var feeds by mutableStateOf<List<DavFeed>?>(null)
        private set
    var page by mutableStateOf<CalendarPage?>(null)
        private set
    var name by mutableStateOf("")
    var address by mutableStateOf("")
    var message by mutableStateOf("")
    var busy by mutableStateOf(false)
        private set

    fun closePage() {
        page = null
        message = ""
    }

    private fun run(clearForm: Boolean = false, action: CalendarLibrary.() -> CalendarPage?) {
        if (busy) return
        busy = true
        message = ""
        scope.launch {
            try {
                val (selected, entries) = withContext(Dispatchers.IO) {
                    val context = currentCoroutineContext()
                    calendarOperation { observe ->
                        val library = store.library(source, observe) { context.ensureActive() }
                        val result = library.action()
                        val list = library.list()
                        if (result != null && result.feed !in list) throw CalendarChanged()
                        result to list
                    }
                }
                feeds = entries
                if (clearForm) {
                    name = ""
                    address = ""
                }
                page = selected
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                page = null
                message = if (e is CalendarChanged) "Kalender wurde inzwischen geändert. Bitte erneut auswählen."
                    else "Kalender konnte nicht geladen werden. Adresse und Verbindung prüfen."
                feeds = try {
                    withContext(Dispatchers.IO) { store.list() }
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    null
                }
            } finally {
                busy = false
            }
        }
    }

    fun load() = run { null }
    fun select(feed: DavFeed) = run { open(feed) }
    fun rename(feed: DavFeed, value: String) = run {
        this.rename(feed, value)
        null
    }
    fun remove(feed: DavFeed) = run {
        this.remove(feed)
        null
    }

    fun subscribe(label: String, url: String) = run(clearForm = true) { add(label.ifBlank { null }, url) }

    fun confirmAddress(): HttpUrl? {
        val normalized = runCatching { subscriptionUrl(address.trim()) }.getOrNull()
        if (normalized == null || feeds.orEmpty().any { it.url == normalized.toString() }) {
            message = "Öffentliche HTTPS-Adresse ohne Anmeldedaten eingeben. Keine doppelten Abonnements."
            return null
        }
        return normalized
    }
}

@Composable
internal fun DavFeedView(account: Account, back: () -> Unit) = key(account) {
    val context = LocalContext.current.applicationContext
    val source = viewModel<CalendarSource>()
    val scope = rememberCoroutineScope()
    val state = remember(context, source) { SubscriptionState(DavSubscriptions(context, account), source, scope) }
    LaunchedEffect(state) { state.load() }
    fun leave() {
        if (state.page == null) back() else state.closePage()
    }
    BackHandler { leave() }
    val page = state.page
    if (page == null) {
        SubscriptionList(state, ::leave)
    } else {
        SubscriptionMonth(page, source, ::leave)
    }
}

@Composable
private fun CalendarHeading(title: String, busy: Boolean, status: String, back: () -> Unit) {
    TextButton(onClick = back) { Text("Zurück") }
    Text(title, style = MaterialTheme.typography.titleLarge)
    Text("Schreibgeschützt · Aktualisierung nach einer Stunde beim Öffnen")
    if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
    if (status.isNotEmpty()) Text(status)
}

@Composable
private fun SubscriptionList(state: SubscriptionState, back: () -> Unit) {
    var confirm by remember { mutableStateOf<HttpUrl?>(null) }
    var rename by remember { mutableStateOf<DavFeed?>(null) }
    var remove by remember { mutableStateOf<DavFeed?>(null) }
    val feeds = state.feeds
    val canAct = !state.busy && confirm == null && rename == null && remove == null
    Column(Modifier.fillMaxSize().imePadding()) {
        CalendarHeading("Kalenderabonnements", state.busy, state.message, back)
        LazyColumn(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (feeds == null) {
                if (!state.busy) item { Button(onClick = state::load) { Text("Erneut versuchen") } }
            } else {
                item {
                    Text("${feeds.size} von $subscriptionLimit Kalendern")
                    if (feeds.size < subscriptionLimit) {
                        OutlinedTextField(state.name, { state.name = it.take(160) }, Modifier.fillMaxWidth(),
                            singleLine = true, enabled = canAct, label = { Text("Name") },
                            placeholder = { Text("Optional, sonst Kalendername oder Server") })
                        OutlinedTextField(state.address, {
                            if (it.length <= 4096) state.address = it else {
                                state.address = ""
                                state.message = "Die Kalenderadresse ist zu lang."
                            }
                        }, Modifier.fillMaxWidth(), singleLine = true, enabled = canAct,
                            label = { Text("HTTPS- oder webcal-Adresse") }, visualTransformation = PasswordVisualTransformation())
                        Button(enabled = canAct && state.address.isNotBlank(),
                            onClick = { confirm = state.confirmAddress() }) { Text("Abonnieren") }
                    }
                }
                items(feeds.asReversed(), key = { it.id }) { entry ->
                    Text(entry.name, style = MaterialTheme.typography.titleMedium)
                    Text(entry.host ?: "Ungültige Adresse. Dieses Abo entfernen und neu anlegen.")
                    if (entry.saved >= 0) Text("Stand vom " + Instant.ofEpochMilli(entry.saved)
                        .atZone(ZoneId.systemDefault()).toLocalDateTime().withNano(0))
                    FlowRow {
                        Button(enabled = canAct && entry.host != null, onClick = { state.select(entry) }) { Text("Öffnen") }
                        TextButton(enabled = canAct, onClick = { rename = entry }) { Text("Umbenennen") }
                        TextButton(enabled = canAct, onClick = { remove = entry }) { Text("Entfernen") }
                    }
                }
            }
        }
    }
    confirm?.let { url ->
        AlertDialog(
            onDismissRequest = { confirm = null }, title = { Text("Kalender abonnieren?") },
            text = { Text("Die Adresse wird über HTTPS von ${url.host} abgerufen. Der Anbieter erhält Verbindungsdaten. Die Kopie wird verschlüsselt gespeichert.") },
            confirmButton = {
                Button(onClick = {
                    confirm = null
                    state.subscribe(state.name, url.toString())
                }) { Text("Verbinden") }
            },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Abbrechen") } })
    }
    rename?.let { entry ->
        var updated by remember(entry) { mutableStateOf(entry.name) }
        AlertDialog(onDismissRequest = { rename = null }, title = { Text("Kalender umbenennen") },
            text = {
                OutlinedTextField(updated, { updated = it.take(160) }, label = { Text("Neuer Name") }, singleLine = true)
            },
            confirmButton = {
                Button(enabled = updated.isNotBlank() && updated.none(Char::isISOControl), onClick = {
                    rename = null
                    state.rename(entry, updated)
                }) { Text("Speichern") }
            },
            dismissButton = { TextButton(onClick = { rename = null }) { Text("Abbrechen") } })
    }
    remove?.let { entry ->
        AlertDialog(onDismissRequest = { remove = null }, title = { Text("Abo und Kopie löschen?") },
            text = { Text(entry.name) },
            confirmButton = {
                Button(onClick = {
                    remove = null
                    state.remove(entry)
                }) { Text("Entfernen") }
            },
            dismissButton = { TextButton(onClick = { remove = null }) { Text("Abbrechen") } })
    }
}

private class CalendarMonth(val days: List<DavDay>, val incomplete: Boolean)

private fun expandMonth(events: List<DavDocument>, visible: LocalDate, checkActive: () -> Unit): CalendarMonth {
    var incomplete = false
    val until = visible.plusMonths(1)
    val rows = events.asSequence().flatMap { event ->
        checkActive()
        event.days(visible, until, { incomplete = true }, checkActive).asSequence()
    }.take(5001).toList()
    return CalendarMonth(rows.take(5000).sortedBy { it.date }, incomplete || rows.size > 5000)
}

@Composable
private fun SubscriptionMonth(page: CalendarPage, source: CalendarSource, back: () -> Unit) {
    var visible by remember(page) { mutableStateOf(source.month()) }
    val month by key(page, visible) {
        produceState<CalendarMonth?>(null) {
            value = try {
                withContext(Dispatchers.Default) {
                    val context = currentCoroutineContext()
                    expandMonth(page.events, visible) { context.ensureActive() }
                }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                CalendarMonth(emptyList(), true)
            }
        }
    }
    val result = month
    val status = when {
        result == null -> ""
        page.stale -> "Abruf fehlgeschlagen · gespeicherte Ansicht"
        page.events.size == 1 -> "1 Eintrag"
        else -> "${page.events.size} Einträge"
    }
    LazyColumn(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            CalendarHeading(page.feed.name, result == null, status, back)
            Row {
                TextButton(onClick = { visible = visible.minusMonths(1) }) { Text("‹") }
                TextButton(onClick = { visible = source.month() }) { Text(visible.toString().take(7)) }
                TextButton(onClick = { visible = visible.plusMonths(1) }) { Text("›") }
            }
            if (result?.incomplete == true) Text("Die Termine dieses Monats konnten nicht vollständig angezeigt werden.")
            else if (result != null && result.days.isEmpty()) Text("Keine Termine in diesem Monat")
        }
        items(result?.days.orEmpty()) { instance ->
            val event = instance.document
            Text(instance.subscriptionStart())
            Text(event.field("SUMMARY"), style = MaterialTheme.typography.titleMedium)
            if (event.field("LOCATION").isNotEmpty()) Text(event.field("LOCATION"))
            if (event.field("DESCRIPTION").isNotEmpty()) Text(event.field("DESCRIPTION"))
            DavJoin(event)
            HorizontalDivider()
        }
    }
}
