package org.schwier.leoposta

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import java.time.LocalDate
import java.time.Instant
import java.time.ZoneId
import okhttp3.HttpUrl

@Composable
internal fun DavJoin(document: DavDocument) {
    val context = LocalContext.current
    val links = remember(document) { document.meetingLinks() }
    var selected by remember(document) { mutableStateOf<HttpUrl?>(null) }
    var failed by remember(document) { mutableStateOf(false) }
    links.forEach { link ->
        OutlinedButton(onClick = { selected = link }) { Text("Teilnehmen · ${link.host}") }
    }
    if (failed) Text("Keine App zum Öffnen gefunden.")
    selected?.let { link ->
        AlertDialog(onDismissRequest = { selected = null },
            title = { Text("Bei ${link.host} teilnehmen?") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Externer Link. Beim Öffnen erhält der Anbieter Verbindungsdaten.")
                    Text(link.toString())
                }
            },
            confirmButton = {
                Button(onClick = {
                    selected = null
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link.toString())).addCategory(Intent.CATEGORY_BROWSABLE)
                    failed = runCatching { context.startActivity(intent) }.isFailure
                }) { Text("Öffnen") }
            },
            dismissButton = { TextButton(onClick = { selected = null }) { Text("Abbrechen") } })
    }
}

@Composable
internal fun DavFeedView(account: Account, back: () -> Unit) {
    val context = LocalContext.current.applicationContext
    val store = remember(account) { DavSubscriptions(context, account) }
    var feeds by remember { mutableStateOf(emptyList<DavFeed>()) }
    var events by remember { mutableStateOf(emptyList<DavDocument>()) }
    var active by remember { mutableStateOf<DavFeed?>(null) }
    var confirm by remember { mutableStateOf(false) }
    var remove by remember { mutableStateOf<DavFeed?>(null) }
    var name by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    var feedback by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(true) }
    var visible by remember { mutableStateOf(LocalDate.now().withDayOfMonth(1)) }
    val scope = rememberCoroutineScope()
    fun run(action: suspend () -> Unit) {
        busy = true
        feedback = ""
        scope.launch {
            try {
                action()
                feeds = withContext(Dispatchers.IO) { store.list() }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                feedback = "Kalender konnte nicht geladen werden. Adresse und Verbindung prüfen."
            } finally {
                busy = false
            }
        }
    }
    suspend fun show(feed: DavFeed) {
        events = emptyList()
        active = feed
        val (items, stale) = withContext(Dispatchers.IO) { store.refresh(feed) }
        events = items
        feedback = if (stale) "Abruf fehlgeschlagen · gespeicherte Ansicht" else "${items.size} Einträge"
    }
    LaunchedEffect(account) { run { } }
    fun leave() {
        if (active == null) back() else {
            active = null
            events = emptyList()
            feedback = ""
        }
    }
    BackHandler { if (!busy) leave() else back() }
    val selected = active
    val days by produceState<List<DavDay>>(emptyList(), events, visible) {
        value = withContext(Dispatchers.Default) {
            events.asSequence().flatMap { it.days(visible, visible.plusMonths(1)).asSequence() }
                .take(5000).sortedBy { it.date }.toList()
        }
    }
    LazyColumn(Modifier.fillMaxSize().imePadding(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            TextButton(onClick = { if (busy) back() else leave() }) { Text("Zurück") }
            Text(selected?.name ?: "Kalenderabonnements", style = MaterialTheme.typography.titleLarge)
            Text("Schreibgeschützt · Aktualisierung nach einer Stunde beim Öffnen")
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (feedback.isNotEmpty()) Text(feedback)
        }
        if (selected == null) {
            items(feeds) { entry ->
                Text(entry.name, style = MaterialTheme.typography.titleMedium)
                Text(subscriptionUrl(entry.url).host)
                if (entry.saved >= 0) Text("Stand: " + Instant.ofEpochMilli(entry.saved)
                    .atZone(ZoneId.systemDefault()).toLocalDateTime().withNano(0))
                Row {
                    Button(enabled = !busy, onClick = { run { show(entry) } }) { Text("Öffnen") }
                    TextButton(enabled = !busy, onClick = { remove = entry }) { Text("Entfernen") }
                }
            }
            item {
                Text("${feeds.size} von 10 Kalendern")
                OutlinedTextField(name, { name = it.take(160) }, Modifier.fillMaxWidth(), singleLine = true,
                    enabled = !busy, label = { Text("Name") })
                OutlinedTextField(url, { url = it.take(4096) }, Modifier.fillMaxWidth(), singleLine = true,
                    enabled = !busy, label = { Text("HTTPS- oder webcal-Adresse") },
                    visualTransformation = PasswordVisualTransformation())
                Button(enabled = !busy && feeds.size < 10 && name.isNotBlank() && url.isNotBlank(), onClick = {
                    if (runCatching { subscriptionUrl(url) }.isSuccess && feeds.none { it.url == subscriptionUrl(url).toString() })
                        confirm = true else feedback = "Öffentliche HTTPS-Adresse ohne Anmeldedaten eingeben. Keine doppelten Abonnements."
                }) { Text("Abonnieren") }
            }
        } else {
            item {
                Row {
                    TextButton(onClick = { visible = visible.minusMonths(1) }) { Text("‹") }
                    TextButton(onClick = { visible = LocalDate.now().withDayOfMonth(1) }) { Text(visible.toString().take(7)) }
                    TextButton(onClick = { visible = visible.plusMonths(1) }) { Text("›") }
                }
                if (!busy && days.isEmpty()) Text("Keine Termine in diesem Monat")
            }
            items(days) { instance ->
                val event = instance.document
                Text(instance.date.toString() + " " + event.field("DTSTART").drop(10))
                Text(event.field("SUMMARY"), style = MaterialTheme.typography.titleMedium)
                if (event.field("LOCATION").isNotEmpty()) Text(event.field("LOCATION"))
                if (event.field("DESCRIPTION").isNotEmpty()) Text(event.field("DESCRIPTION"))
                DavJoin(event)
                HorizontalDivider()
            }
        }
    }
    if (confirm) AlertDialog(
        onDismissRequest = { confirm = false },
        title = { Text("Kalender abonnieren?") },
        text = { Text("Die Adresse wird über HTTPS von ${subscriptionUrl(url).host} abgerufen. Der Anbieter erhält Verbindungsdaten. Die Kopie wird verschlüsselt gespeichert.") },
        confirmButton = {
            Button(onClick = {
                confirm = false
                val label = name.trim()
                val address = url.trim()
                run {
                    feeds = withContext(Dispatchers.IO) {
                        store.add(label, address)
                        store.list()
                    }
                    url = ""
                    name = ""
                    show(feeds.last())
                }
            }) { Text("Verbinden") }
        },
        dismissButton = { TextButton(onClick = { confirm = false }) { Text("Abbrechen") } })
    remove?.let { entry ->
        AlertDialog(onDismissRequest = { remove = null }, title = { Text("Abo und Kopie löschen?") },
            text = { Text(entry.name) },
            confirmButton = { Button(onClick = {
                remove = null
                run { withContext(Dispatchers.IO) { store.remove(entry) } }
            }) { Text("Entfernen") } },
            dismissButton = { TextButton(onClick = { remove = null }) { Text("Abbrechen") } })
    }
}

@Composable
internal fun DavDuplicates(rows: List<DavResource>, cancel: () -> Unit, merge: (DavResource, DavResource) -> Unit) {
    var candidates by remember { mutableStateOf<List<DavPair>?>(null) }
    var selected by remember { mutableStateOf<DavPair?>(null) }
    val pair = selected
    val inGroup = remember(rows, pair) { pair != null && referencedContact(rows, rows[pair.drop]) }
    LaunchedEffect(rows) {
        candidates = withContext(Dispatchers.Default) { duplicatePairs(rows.map { it.document }) }
    }
    AlertDialog(
        onDismissRequest = cancel,
        title = { Text(if (pair == null) "Mögliche Duplikate" else "Zusammenführen prüfen") },
        text = {
            if (pair == null) {
                LazyColumn {
                    item { Text(candidates?.let { "${it.size} Paare · maximal 300" } ?: "Suche läuft …") }
                    items(candidates.orEmpty()) { item ->
                        val keep = rows[item.keep].document
                        val drop = rows[item.drop].document
                        Text(if (item.strong) "Gleiche E-Mail oder Telefonnummer" else "Nur gleicher Name")
                        Text(keep.field("FN") + " • " + drop.field("FN"))
                        TextButton(onClick = { selected = item }) { Text("Vergleichen") }
                    }
                }
            } else {
                val keep = rows[pair.keep]
                val drop = rows[pair.drop]
                val preview = remember(pair) { runCatching { keep.document.mergedCard(drop.document) }.getOrNull() }
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Erster Kontakt bleibt. Der zweite wird erst nach Prüfung der gespeicherten Daten gelöscht.")
                    if (!pair.strong) Text("Nur die Namen stimmen überein.", color = MaterialTheme.colorScheme.error)
                    for ((name, card) in listOf("Behalten" to keep.document, "Entfernen" to drop.document)) {
                        Text(name, style = MaterialTheme.typography.titleMedium)
                        for (key in DavKind.Contact.fields.keys) for (value in card.values(key)) Text(value)
                    }
                    Text("Vorschau", style = MaterialTheme.typography.titleMedium)
                    if (inGroup) Text("Der zweite Kontakt gehört zu einem Verteiler und kann hier nicht entfernt werden.")
                    else if (preview == null) Text("Diese Kontakte lassen sich nicht sicher zusammenführen.")
                    else Text(preview.take(8192))
                }
            }
        },
        confirmButton = {
            if (pair != null) {
                val keep = rows[pair.keep]
                val drop = rows[pair.drop]
                Button(onClick = { merge(keep, drop) },
                    enabled = !inGroup && runCatching { keep.document.mergedCard(drop.document); Dav.strong(keep.etag); Dav.strong(drop.etag) }.isSuccess) {
                    Text("Zusammenführen")
                }
            }
        },
        dismissButton = { TextButton(onClick = { if (pair == null) cancel() else selected = null }) {
            Text(if (pair == null) "Schließen" else "Zurück")
        } }
    )
}

@Composable
internal fun DavParticipants(account: Account, close: () -> Unit, insert: (String, String) -> Unit) {
    val scope = rememberCoroutineScope()
    var folders by remember { mutableStateOf(listOf("INBOX")) }
    var selected by remember { mutableStateOf(setOf("INBOX")) }
    var busy by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf("") }
    var results by remember { mutableStateOf(emptyList<DavAddress>()) }
    fun load(action: () -> Unit) {
        busy = true
        scope.launch {
            try {
                withContext(Dispatchers.IO) { action() }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                problem = "Ordner oder Nachrichten konnten nicht abgerufen werden."
            } finally {
                busy = false
            }
        }
    }
    AlertDialog(onDismissRequest = close, title = { Text("Kontakte aus E-Mails") },
        text = {
            LazyColumn {
                item {
                    Text("Absender, An und Cc · die letzten 500 Nachrichten pro ausgewähltem Ordner · bis zu 100 Treffer")
                    if (problem.isNotEmpty()) Text(problem)
                    OutlinedTextField(query, { query = it }, label = { Text("Name oder E-Mail") }, enabled = !busy, singleLine = true)
                    TextButton(enabled = !busy, onClick = {
                        load { folders = participantFolders(account) }
                    }) { Text("Ordner abrufen") }
                }
                items(folders) { folder ->
                    Row {
                        Checkbox(folder in selected, {
                            selected = if (it) selected + folder else selected - folder
                        }, enabled = !busy && (folder in selected || selected.size < 8))
                        Text(folder)
                    }
                }
                item {
                    Button(enabled = !busy && selected.isNotEmpty(), onClick = {
                        val search = query
                        val source = selected
                        load {
                            val allowed = participantFolders(account)
                            val all = source.filter { it in allowed }.flatMap { Mail.list(account, it, 500) }
                            results = suggestedContacts(all, search, account.email)
                            problem = if (results.isEmpty()) "Keine Treffer" else ""
                        }
                    }) { Text("Suchen") }
                    if (busy) LinearProgressIndicator()
                }
                items(results) { result ->
                    Text(result.name)
                    TextButton(enabled = !busy, onClick = { insert(result.name, result.email) }) { Text(result.email) }
                }
            }
        },
        confirmButton = { TextButton(onClick = close) { Text("Schließen") } })
}
@Composable
internal fun DavRepeat(rule: String, enabled: Boolean, start: String, change: (String) -> Unit) {
    val frequencies = mapOf("Täglich" to "DAILY", "Wöchentlich" to "WEEKLY", "Monatlich" to "MONTHLY",
        "Jährlich" to "YEARLY", "Keine" to "")
    val parts = rule.split(';').filter { it.isNotBlank() }.associate { it.substringBefore('=') to it.substringAfter('=') }
    fun set(key: String, value: String) {
        val fields = parts.toMutableMap()
        if (value.isBlank()) fields.remove(key) else fields[key] = value
        if (key == "COUNT") fields.remove("UNTIL")
        if (key == "UNTIL") fields.remove("COUNT")
        if (key == "FREQ" && value != "WEEKLY") fields.remove("BYDAY")
        change(if ("FREQ" in fields) fields.entries.joinToString(";") { it.key + "=" + it.value } else "")
    }
    Text("Wiederholung: $rule")
    frequencies.entries.chunked(2).forEach { pair ->
        Row {
            pair.forEach { (name, value) ->
                TextButton(enabled = enabled && value != parts["FREQ"], onClick = { set("FREQ", value) }) { Text(name) }
            }
        }
    }
    if (rule.isBlank()) return
    if (parts["FREQ"] == "WEEKLY") {
        val selected = parts["BYDAY"].orEmpty().split(',').filter(String::isNotBlank).toSet()
        val days = mapOf("Mo" to "MO", "Di" to "TU", "Mi" to "WE", "Do" to "TH",
            "Fr" to "FR", "Sa" to "SA", "So" to "SU")
        days.entries.chunked(4).forEach { options ->
            Row {
                options.forEach { (title, code) ->
                    FilterChip(selected = code in selected, onClick = {
                        val next = if (code in selected) selected - code else selected + code
                        set("BYDAY", next.joinToString(","))
                    }, enabled = enabled, label = { Text(title) })
                }
            }
        }
    }
    OutlinedTextField(parts["INTERVAL"].orEmpty(), { set("INTERVAL", it.filter(Char::isDigit).take(6)) },
        label = { Text("Intervall (Standard: 1)") }, enabled = enabled, singleLine = true)
    OutlinedTextField(parts["COUNT"].orEmpty(), { set("COUNT", it.filter(Char::isDigit).take(6)) },
        label = { Text("Anzahl oder Enddatum") }, enabled = enabled, singleLine = true)
    var limit by remember { mutableStateOf(parts["UNTIL"].orEmpty().take(8)) }
    OutlinedTextField(limit, {
        limit = it.filter(Char::isDigit).take(8)
        val suffix = if (start.length > 10 && limit.isNotEmpty()) "T235959" + if (start.endsWith('Z')) "Z" else "" else ""
        set("UNTIL", limit + suffix)
    }, label = { Text("Bis einschließlich JJJJMMTT") }, enabled = enabled, singleLine = true)
}
