package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import java.time.LocalDate
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
internal fun DavScreen(account: Account, close: () -> Unit, proposedContact: DavAddress? = null,
                       initialKind: DavKind = DavKind.Contact, related: ((ContactMailHit) -> Boolean)? = null,
                       compose: (String) -> Unit) {
    var kind by remember(account) { mutableStateOf(initialKind) }
    var feeds by remember(account) { mutableStateOf(false) }
    var suggested by remember(account, proposedContact) { mutableStateOf(proposedContact) }
    val edits = viewModel<ContactEditSession>()
    val contact = edits.current
    if (contact != null) {
        ContactEditor(account, contact, edits)
        return
    }
    if (feeds) {
        DavFeedView(account) { feeds = false }
        return
    }
    BackHandler { close() }
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 16.dp)) {
        Row {
            TextButton(onClick = close) { Text("Zurück") }
            DavKind.entries.forEach { option ->
                TextButton(onClick = { kind = option }, enabled = option != kind) { Text(option.label) }
            }
        }
        if (kind == DavKind.Event) {
            TextButton(onClick = { feeds = true }) { Text("Kalenderabonnements") }
        }
        key(account, kind) {
            CollectionView(account, kind, suggested, { suggested = null }, close, related, compose)
        }
    }
}

@Composable
private fun CollectionView(
    account: Account, kind: DavKind, suggested: DavAddress?, consume: () -> Unit, close: () -> Unit,
    related: ((ContactMailHit) -> Boolean)?, compose: (String) -> Unit
) {
    val files = viewModel<DavFileSession>()
    val edits = viewModel<ContactEditSession>()
    val book = viewModel<DavClient>()
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    var saved by remember { mutableStateOf<DavLogin?>(null) }
    var busy by remember { mutableStateOf(true) }
    var feedback by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    var user by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var discovering by remember { mutableStateOf(false) }
    var collections by remember { mutableStateOf(emptyList<DavCollection>()) }
    var confirming by remember { mutableStateOf<DavLogin?>(null) }
    var query by remember { mutableStateOf("") }
    var rows by remember { mutableStateOf<List<DavResource>>(emptyList()) }

    var creating by remember { mutableStateOf(false) }
    var editing by remember { mutableStateOf<DavResource?>(null) }
    var deleting by remember { mutableStateOf<DavResource?>(null) }
    var selectedDay by remember { mutableStateOf<LocalDate?>(null) }
    var duplicates by remember { mutableStateOf(false) }
    var participants by remember { mutableStateOf(false) }
    var duplicate by remember { mutableStateOf<DavAddress?>(null) }
    var contactMail by remember { mutableStateOf<DavDocument?>(null) }
    var defaults by remember { mutableStateOf(emptyMap<String, String>()) }
    var date by remember { mutableStateOf(LocalDate.now()) }
    var view by remember { mutableStateOf(if (kind == DavKind.Event) "Monat" else "Alle") }

    fun runTask(action: suspend () -> Unit) {
        busy = true
        feedback = ""
        scope.launch {
            try {
                action()
            } catch (e: kotlinx.coroutines.CancellationException) {
                throw e
            } catch (_: DavConflict) {
                feedback = "Andernorts geändert. Vor weiteren Änderungen neu abrufen."
            } catch (_: Exception) {
                feedback = "Vorgang fehlgeschlagen. Zugangsdaten, Sammlungs-URL und Verbindung prüfen."
            } finally {
                busy = false
            }
        }
    }

    fun createContact(person: DavAddress) {
        defaults = mapOf("FN" to person.name, "EMAIL" to person.email)
        creating = true
    }

    val pending by rememberUpdatedState(suggested)
    suspend fun refresh(login: DavLogin) {
        rows = withContext(Dispatchers.IO) {
            book.list(login, kind)
        }
        feedback = "${rows.size} Einträge"
        val person = pending
        if (person != null && kind == DavKind.Contact && login.url.endsWith('/')) {
            consume()
            if (hasContactAddress(rows, person.email)) duplicate = person
            else createContact(person)
        }
    }

    fun propose(login: DavLogin) {
        if (busy || confirming != null) return
        try {
            confirming = DavDiscovery.forCollection(login)
        } catch (_: IllegalArgumentException) {
            feedback = "Die Sammlungsadresse ist ungültig oder zu lang."
        }
    }

    LaunchedEffect(Unit) {
        runTask {
            val login = withContext(Dispatchers.IO) { Dav.load(context, account, kind) }
            saved = login
            if (login != null) refresh(login)
        }
    }

    val active = saved
    val canWrite = active != null && active.url.endsWith('/') && !busy
    val existing = duplicate
    if (existing != null && active != null) DuplicateAddress(existing, active, close) {
        duplicate = null
        createContact(existing)
    }
    val searching = contactMail
    if (searching != null && related != null) {
        ContactMailDialog(account, searching, { contactMail = null }, related)
    }
    if (participants) DavParticipants(account, { participants = false }) { name, email ->
        participants = false
        defaults = mapOf("FN" to name, "EMAIL" to email)
        creating = true
    }
    if (duplicates && active != null) DavDuplicates(rows, { duplicates = false }) { keep, drop ->
        duplicates = false
        runTask {
            try {
                withContext(Dispatchers.IO) { Dav.merge(active, keep, drop) }
            } catch (e: Exception) {
                rows = emptyList()
                throw e
            }
            rows = emptyList()
            refresh(active)
        }
    }
    if (active != null && (creating || editing != null)) {
        if (kind == DavKind.Contact) {
            LaunchedEffect(active, editing, creating) {
                if (edits.current == null && canWrite && editing?.document?.writable != false) {
                    edits.open(account, active, editing, defaults)
                } else feedback = "Kontakt kann nicht bearbeitet werden."
                creating = false
                editing = null
            }
            return
        }
        val master = editing?.document
        val original = selectedDay
        val draft = remember(master, original) {
            if (original == null) master else runCatching { master?.instance(original) }.getOrNull()
        }
        if (original != null && draft == null) {
            LaunchedEffect(original) {
                editing = null
                selectedDay = null
                feedback = "Dieser Serientermin kann nicht sicher bearbeitet werden."
            }
            return
        }
        DavForm(kind, draft, busy, feedback, defaults, original != null, {
            selectedDay = null
            creating = false
            editing = null
        }) { fields ->
            val previous = editing
            runTask {
                withContext(Dispatchers.IO) {
                    if (original != null) Dav.modifyInstance(active, requireNotNull(previous), original, fields)
                    else Dav.put(active, kind, previous, fields)
                }
                selectedDay = null
                creating = false
                editing = null
                rows = emptyList()
                refresh(active)
            }
        }
    }
    deleting?.let { row ->
        val original = selectedDay
        AlertDialog(onDismissRequest = { deleting = null }, title = {
            Text(when {
                original != null -> "Nur diesen Termin löschen?"
                row.document.field("RRULE").isNotBlank() -> "Ganze Serie löschen?"
                else -> "Eintrag löschen?"
            })
        },
            text = { Text(row.document.field(if (kind == DavKind.Contact) "FN" else "SUMMARY")) },
            confirmButton = {
                Button(onClick = {
                    deleting = null
                    runTask {
                        withContext(Dispatchers.IO) {
                            if (original != null) Dav.modifyInstance(requireNotNull(active), row, original, null)
                            else Dav.delete(requireNotNull(active), row)
                        }
                        selectedDay = null
                        rows = emptyList()
                        refresh(requireNotNull(active))
                    }
                }) { Text("Löschen") }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Abbrechen") } })
    }

    if (discovering) {
        AlertDialog(
            onDismissRequest = { discovering = false },
            title = { Text("Sammlungen suchen?") },
            text = { Text("Zum Abrufen der Liste werden die DAV-Zugangsdaten an diesen Server gesendet. Gespeichert wird erst beim Verbinden.\n$url") },
            confirmButton = {
                TextButton(onClick = {
                    discovering = false
                    val login = DavLogin(url, user, password)
                    collections = emptyList()
                    runTask {
                        collections = withContext(Dispatchers.IO) { Dav.discover(login, kind) }
                        feedback = if (collections.isEmpty()) "Keine passende Sammlung gefunden." else "Sammlung auswählen"
                    }
                }) { Text("Suchen") }
            },
            dismissButton = { TextButton(onClick = { discovering = false }) { Text("Abbrechen") } }
        )
    }

    val proposed = confirming
    if (proposed != null) {
        AlertDialog(
            onDismissRequest = { confirming = null },
            title = { Text("DAV-Zugang speichern und verbinden?") },
            text = { Text("Für ${account.email} werden die DAV-Zugangsdaten verschlüsselt gespeichert und an diese Sammlung gesendet:\n${proposed.url}") },
            confirmButton = {
                TextButton(onClick = {
                    if (confirming !== proposed || busy) return@TextButton
                    confirming = null
                    runTask {
                        withContext(Dispatchers.IO) { Dav.save(context, account, kind, proposed) }
                        collections = emptyList()
                        saved = proposed
                        rows = emptyList()
                        password = ""
                        user = ""
                        url = ""
                        refresh(proposed)
                    }
                }) { Text("Verbinden") }
            },
            dismissButton = { TextButton(onClick = { confirming = null }) { Text("Abbrechen") } }
        )
    }

    val whenKey = if (kind == DavKind.Task) "DUE" else "DTSTART"
    val filtered by produceState<List<Pair<DavResource, DavDay?>>>(emptyList(), query, rows, date, view) {
        value = emptyList()
        value = withContext(Dispatchers.Default) {
            val start = when (view) {
                "Jahr" -> date.withDayOfYear(1)
                "Monat" -> date.withDayOfMonth(1)
                "Woche" -> date.minusDays(date.dayOfWeek.value - 1L)
                else -> date
            }
            val until = when (view) {
                "Jahr" -> start.plusYears(1)
                "Monat" -> start.plusMonths(1)
                "Woche" -> start.plusWeeks(1)
                else -> start.plusDays(1)
            }
            rows.asSequence().flatMap { row ->
                if (view == "Alle") sequenceOf(row to null)
                else row.document.days(start, until).asSequence().map { row to it }
            }.filter { (row, day) ->
                val doc = day?.document ?: row.document
                if (kind == DavKind.Contact) doc.matchesContact(query)
                else kind.fields.keys.any { key -> doc.values(key).any { it.contains(query, true) } }
            }.take(10000).sortedBy { (row, day) ->
                day?.date?.toString().orEmpty() + (day?.document ?: row.document)
                    .field(if (kind == DavKind.Contact) "FN" else whenKey).lowercase()
            }.toList()
        }
    }
    val showSetup = active == null && !busy
    val showActions = active != null || feedback.isNotEmpty()
    val choices = collections
    val showRows = rows.isNotEmpty()
    val results = filtered
    LazyColumn(Modifier.fillMaxSize().imePadding(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Text(kind.label, style = MaterialTheme.typography.titleLarge)
            Text(account.email)
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (feedback.isNotEmpty()) Text(feedback)
        }
        val login = active
        if (showSetup) {
            item {
                Text("DAV-Server per HTTPS eingeben und Sammlungen suchen oder direkt eine Sammlung verbinden.")
                OutlinedTextField(url, { url = it; collections = emptyList(); feedback = "" }, Modifier.fillMaxWidth(), singleLine = true,
                    label = { Text("Server- oder Sammlungs-URL") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
                OutlinedTextField(user, { user = it; collections = emptyList(); feedback = "" }, Modifier.fillMaxWidth(), singleLine = true,
                    label = { Text("DAV-Benutzername") })
                OutlinedTextField(password, { password = it; collections = emptyList(); feedback = "" }, Modifier.fillMaxWidth(), singleLine = true,
                    label = { Text("DAV-Passwort") }, visualTransformation = PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                val ready = user.isNotBlank() && password.isNotEmpty() && url.isNotBlank()
                fun valid(): Boolean {
                    if (runCatching { Dav.endpoint(url) }.isFailure) {
                        feedback = "HTTPS-Adresse ohne Benutzerinfo, Suchparameter oder Fragment eingeben."
                        return false
                    }
                    if (':' in user || listOf(url, user, password).any { value ->
                            value.length > 4096 || value.any(Char::isISOControl)
                        }) {
                        feedback = "Zugangsdaten prüfen."
                        return false
                    }
                    return true
                }
                Button(onClick = { if (valid()) discovering = true }, enabled = ready) { Text("Sammlungen suchen") }
                TextButton(onClick = { if (valid()) propose(DavLogin(url, user, password)) }, enabled = ready) { Text("Direkt verbinden") }
            }
            items(choices) { collection ->
                OutlinedButton(onClick = {
                    url = collection.url
                    collections = emptyList()
                    feedback = ""
                    propose(DavLogin(collection.url, user, password))
                }) { Text(collection.title + "\n" + collection.url) }
            }
        }
        if (showActions) {
            item {
                if (login != null) {
                    Text(login.url)
                    if (!login.url.endsWith('/')) {
                        Text("Zum Bearbeiten und für den Dateiaustausch muss die Sammlungsadresse mit / enden.")
                        OutlinedButton(enabled = !busy, onClick = { propose(login) }) { Text("Sammlungsadresse prüfen") }
                    }
                    Button(enabled = canWrite, onClick = {
                        defaults = if (kind == DavKind.Event && view != "Alle") {
                            mapOf("DTSTART" to "$date 09:00", "DTEND" to "$date 10:00")
                        } else emptyMap()
                        creating = true
                    }) { Text("Neu") }
                    if (kind == DavKind.Contact) {
                        TextButton(enabled = canWrite, onClick = { participants = true }) { Text("Aus E-Mails hinzufügen") }
                        TextButton(enabled = canWrite && rows.size > 1, onClick = { duplicates = true }) { Text("Duplikate finden") }
                    }
                    Button(onClick = { runTask { refresh(login) } }, enabled = !busy) { Text("Abrufen") }
                    if (kind != DavKind.Task) DavFileButton(account, kind, login, files, canWrite)
                }
                TextButton(enabled = !busy, onClick = {
                    runTask {
                        withContext(Dispatchers.IO) { Dav.remove(context, account, kind) }
                        saved = null
                        rows = emptyList()
                        query = ""
                        password = ""
                    }
                }) { Text("Zugangsdaten löschen") }
            }
        }
        if (showRows) {
            item {
                OutlinedTextField(query, { query = it }, Modifier.fillMaxWidth(), singleLine = true,
                    label = { Text("Suchen") })
            }
            if (kind != DavKind.Contact) item {
                Row {
                    for (mode in listOf("Alle", "Tag", "Woche", "Monat", "Jahr")) {
                        TextButton(onClick = { view = mode }, enabled = view != mode,
                            contentPadding = PaddingValues(4.dp)) { Text(mode) }
                    }
                }
                if (view != "Alle") {
                    fun shift(n: Long) {
                        date = when (view) {
                            "Jahr" -> date.plusYears(n)
                            "Monat" -> date.plusMonths(n)
                            "Woche" -> date.plusWeeks(n)
                            else -> date.plusDays(n)
                        }
                    }
                    Row {
                        TextButton(onClick = { shift(-1) }) { Text("‹") }
                        TextButton(onClick = { date = LocalDate.now() }) { Text(date.toString()) }
                        TextButton(onClick = { shift(1) }) { Text("›") }
                    }
                }
            }
            items(results) { (row, occurrence) ->
                val doc = occurrence?.document ?: row.document
                if (kind == DavKind.Contact) ContactPreview(doc)
                if (occurrence != null) Text(occurrence.date.toString(), style = MaterialTheme.typography.labelLarge)
                Text(doc.field(if (kind == DavKind.Contact) "FN" else "SUMMARY"),
                    style = MaterialTheme.typography.titleMedium)
                kind.fields.forEach { (name, label) ->
                    if (name !in listOf("FN", "SUMMARY")) doc.values(name).forEach { value ->
                        if (name == "EMAIL" && validRecipient(value)) TextButton(onClick = { compose(value) }) { Text(value) }
                        else if (name in listOf("DTSTART", "DTEND") && occurrence != null && doc === row.document) {
                            val shift = java.time.temporal.ChronoUnit.DAYS.between(LocalDate.parse(doc.field("DTSTART").take(10)), occurrence.date)
                            val shifted = runCatching { LocalDate.parse(value.take(10)).plusDays(shift).toString() + value.drop(10) }
                                .getOrDefault(value)
                            Text("$label: $shifted")
                        }
                        else Text("$label: $value")
                    }
                }
                if (kind == DavKind.Contact && related != null && contactAddresses(doc).isNotEmpty()) {
                    TextButton(enabled = !busy, onClick = { contactMail = doc }, modifier = Modifier.semantics {
                        contentDescription = "E-Mails mit " + doc.field("FN")
                    }) { Text("Alle E-Mails") }
                }
                if (kind == DavKind.Event) DavJoin(doc)
                if ((row.document.writable || row.document.canEditOccurrence()) && runCatching { Dav.strong(row.etag); Dav.child(requireNotNull(login).url, row.href) }.isSuccess) {
                    Row {
                        val series = row.document.field("RRULE").isNotBlank()
                        val editLabel = if (kind == DavKind.Contact) Modifier.semantics {
                            contentDescription = doc.field("FN") + " bearbeiten"
                        } else Modifier
                        TextButton(modifier = editLabel, enabled = canWrite, onClick = { selectedDay = null; editing = row }) {
                            Text(if (series) "Serie bearbeiten" else "Bearbeiten")
                        }
                        TextButton(enabled = canWrite, onClick = { selectedDay = null; deleting = row }) {
                            Text(if (series) "Serie löschen" else "Löschen")
                        }
                    }
                    if (occurrence != null && row.document.canEditOccurrence()) {
                        Row {
                            TextButton(enabled = canWrite, onClick = { selectedDay = occurrence.original; editing = row }) { Text("Diesen ändern") }
                            TextButton(enabled = canWrite, onClick = { selectedDay = occurrence.original; deleting = row }) { Text("Diesen löschen") }
                        }
                    }
                } else Text("Schreibgeschützt")
                HorizontalDivider()
            }
        }
    }
}

@Composable
private fun DavForm(kind: DavKind, doc: DavDocument?, busy: Boolean, feedback: String,
                    defaults: Map<String, String>, single: Boolean, close: () -> Unit, save: (Map<String, String>) -> Unit) {
    val fields = remember { mutableStateMapOf<String, String>().apply {
        kind.fields.keys.forEach { name ->
            put(name, doc?.field(name) ?: defaults[name].orEmpty())
        }
    } }
    AlertDialog(
        onDismissRequest = { if (!busy) close() },
        title = { Text(if (doc == null) "Neuer Eintrag" else "Eintrag bearbeiten") },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                if (feedback.isNotBlank()) Text(feedback)
                Text("Datum: JJJJ-MM-TT, optional HH:mm. Z für UTC.")
                if (doc?.field("RRULE")?.isNotEmpty() == true) Text("Änderungen betreffen die ganze Serie.")
                kind.fields.forEach { (key, label) ->
                    if (key == "RRULE" && single) return@forEach
                    if (key == "STATUS") {
                        Row {
                            Checkbox(fields[key] == "COMPLETED", {
                                fields[key] = if (it) "COMPLETED" else "NEEDS-ACTION"
                            }, enabled = !busy)
                            Text("Erledigt")
                        }
                    } else if (key == "RRULE" && doc?.writable == false) {
                        Text("Wiederholung: ${fields[key].orEmpty()}")
                    } else if (key == "RRULE") {
                        DavRepeat(fields[key].orEmpty(), !busy, fields["DTSTART"] ?: fields["DUE"].orEmpty()) {
                            fields[key] = it
                        }
                    } else {
                        val zone = doc?.property(key)?.substringBefore(':')?.split(';')
                            ?.firstOrNull { it.startsWith("TZID=", true) }?.substringAfter('=')
                        OutlinedTextField(fields[key].orEmpty(), { fields[key] = it }, Modifier.fillMaxWidth(),
                            label = { Text(if (zone == null) label else "$label ($zone)") }, enabled = !busy && !(doc?.writable == false && key == "DTSTART"), singleLine = key !in listOf("NOTE", "DESCRIPTION"))
                    }
                }
            }
        },
        confirmButton = { Button(enabled = !busy, onClick = { save(fields.toMap()) }) { Text("Speichern") } },
        dismissButton = { TextButton(enabled = !busy, onClick = close) { Text("Abbrechen") } }
    )
}
