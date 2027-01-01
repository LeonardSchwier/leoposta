package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import java.time.LocalDate
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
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
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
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
    var offline by remember(account, kind) { mutableStateOf<DavLogin?>(null) }
    val local = offline
    if (local != null) {
        OfflineDavScreen(account, kind, local) { offline = null }
        return
    }
    val tasks = viewModel<TaskWriteSession>()
    val events = viewModel<AgendaWriteSession>()
    val switches = viewModel<DavSelectionSession>()
    fun canLeave() = !tasks.writing && !events.writing && !switches.busy
    fun leave() { if (canLeave()) close() }
    BackHandler { leave() }
    Column(Modifier.fillMaxSize().safeDrawingPadding().padding(horizontal = 16.dp)) {
        Row {
            TextButton(onClick = ::leave, enabled = canLeave()) { Text("Zurück") }
            DavKind.entries.forEach { option ->
                TextButton(onClick = { if (canLeave()) kind = option },
                    enabled = option != kind && canLeave()) { Text(option.label) }
            }
        }
        if (kind == DavKind.Event) {
            TextButton(enabled = canLeave(), onClick = { if (canLeave()) feeds = true }) { Text("Kalenderabonnements") }
        }
        key(account, kind) {
            CollectionView(account, kind, suggested, { suggested = null }, ::leave, related, compose, tasks, events, switches) { login ->
                if (canLeave()) offline = login
            }
        }
    }
}

@Composable
private fun CollectionView(
    account: Account, kind: DavKind, suggested: DavAddress?, consume: () -> Unit, close: () -> Unit,
    related: ((ContactMailHit) -> Boolean)?, compose: (String) -> Unit,
    tasks: TaskWriteSession, events: AgendaWriteSession, switches: DavSelectionSession, openOffline: (DavLogin) -> Unit
) {
    val files = viewModel<DavFileSession>()
    val edits = viewModel<ContactEditSession>()
    val book = viewModel<DavClient>()
    val context = LocalContext.current.applicationContext
    val scope = rememberCoroutineScope()
    var saved by remember { mutableStateOf<DavLogin?>(null) }
    var hasCopy by remember { mutableStateOf(false) }
    var readOnlyRefresh by remember { mutableStateOf(true) }
    var busy by remember { mutableStateOf(true) }
    var feedback by remember { mutableStateOf("") }
    var url by remember { mutableStateOf("") }
    var user by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    val listState = rememberLazyListState()
    var discovering by remember { mutableStateOf<DavLogin?>(null) }
    var choices by remember { mutableStateOf<DavChoices?>(null) }
    var confirming by remember { mutableStateOf<DavLogin?>(null) }
    var query by remember { mutableStateOf("") }
    var rows by remember { mutableStateOf(emptyList<DavResource>()) }
    var steps by remember { mutableStateOf(TaskSteps(emptyList())) }
    var refreshRequired by remember { mutableStateOf(false) }
    var listedReview by remember { mutableStateOf<DavBinding?>(null) }
    var loadedCalendar by remember { mutableStateOf<DavLogin?>(null) }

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
    fun display(loaded: DavSelection) {
        val login = loaded.login
        rows = loaded.rows
        steps = loaded.steps ?: TaskSteps(emptyList())
        if (kind == DavKind.Event) loadedCalendar = login
        listedReview = when (kind) {
            DavKind.Task -> tasks.pending(account, login)
            DavKind.Event -> events.pending(account, login)
            DavKind.Contact -> null
        }
        refreshRequired = false
        feedback = if (rows.size == 1) "1 Eintrag" else "${rows.size} Einträge"
        val person = pending
        if (person != null && kind == DavKind.Contact && login.url.endsWith('/')) {
            consume()
            if (hasContactAddress(rows, person.email)) duplicate = person
            else createContact(person)
        }
    }

    suspend fun refresh(login: DavLogin) {
        display(withContext(Dispatchers.IO) { DavSelection(login, kind, book.list(login, kind)) })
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
            try {
                snapshotFlow { switches.busy || events.writing }.first { !it }
                val (login, stored) = withContext(Dispatchers.IO) {
                    Dav.load(context, account, kind) to OfflineDavStore.exists(context, account, kind)
                }
                hasCopy = stored
                saved = login
                if (login != null) refresh(login)
            } finally {
                readOnlyRefresh = false
            }
        }
    }

    val active = saved
    var showCalendar by remember(active) { mutableStateOf(false) }
    val review = if (active == null) null else when (kind) {
        DavKind.Task -> tasks.pending(account, active)
        DavKind.Event -> events.pending(account, active)
        DavKind.Contact -> null
    }
    val canWrite = active != null && active.url.endsWith('/') && !busy && !refreshRequired && review == null &&
        !tasks.writing && !events.writing && files.access != null && (kind != DavKind.Event || loadedCalendar == active)
    fun closeEntryEditor() {
        selectedDay = null
        creating = false
        editing = null
        deleting = null
        defaults = emptyMap()
    }

    fun submitTask(login: DavLogin, previous: DavResource?, fields: Map<String, String>?) {
        val grant = files.access ?: return
        if (!canWrite || kind != DavKind.Task || login != saved || busy || refreshRequired) return
        val list = steps
        if (previous != null && !list.contains(previous)) return
        runTask {
            val result = try {
                tasks.submit(account, login) {
                    withContext(Dispatchers.IO) {
                        val job = currentCoroutineContext().job
                        book.task(login, list, previous, fields) {
                            job.ensureActive()
                            grant.checkActive()
                        }
                    }
                } ?: return@runTask
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (_: IllegalArgumentException) {
                feedback = "Aufgabendaten prüfen. Titel, Datum, Wiederholung oder Erinnerung sind ungültig oder werden nicht unterstützt."
                return@runTask
            } catch (error: Exception) {
                closeEntryEditor()
                refreshRequired = true
                feedback = if (error is DavConflict) "Andernorts geändert. Vor weiteren Änderungen neu abrufen."
                    else "Änderung nicht bestätigt. Bitte erst abrufen und auf dem Server prüfen."
                return@runTask
            }
            closeEntryEditor()
            refreshRequired = true
            rows = emptyList()
            val notice = result.notice()
            try {
                grant.checkActive()
                refresh(login)
                feedback = notice + " · " + feedback
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                feedback = "$notice. Die Liste konnte nicht aktualisiert werden. Bitte erneut abrufen."
            }
        }
    }

    fun submitEvent(
        login: DavLogin, previous: DavResource?, original: LocalDate?, fields: Map<String, String>?,
        change: AgendaChange? = null
    ) {
        val grant = files.access ?: return
        if (!canWrite || kind != DavKind.Event || login != saved || busy || refreshRequired || loadedCalendar != login) return
        if (previous != null && (!previous.editableIn(login) || rows.none { it === previous })) return
        if (change != null && !change.current(login, rows, java.time.ZoneId.systemDefault())) {
            feedback = "Die Vorschau ist nicht mehr aktuell. Änderung erneut auswählen."
            return
        }
        runTask {
            try {
                val sent = events.submit(account, login, grant) {
                    withContext(Dispatchers.IO) {
                        val job = currentCoroutineContext().job
                        grant.checkActive()
                        if (Dav.load(context, account, kind) != login) throw DavConflict()
                        book.event(login, previous, original, fields) {
                            job.ensureActive()
                            grant.checkActive()
                        }
                    }
                }
                if (!sent) return@runTask
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (_: IllegalArgumentException) {
                feedback = "Termindaten prüfen. Titel, Datum oder Wiederholung sind ungültig oder werden nicht unterstützt."
                return@runTask
            } catch (error: Exception) {
                refreshRequired = true
                feedback = if (error is DavConflict) "Andernorts geändert. Vor weiteren Änderungen neu abrufen."
                    else "Änderung nicht bestätigt. Bitte erst abrufen und auf dem Server prüfen."
                return@runTask
            }
            closeEntryEditor()
            rows = emptyList()
            loadedCalendar = null
            refreshRequired = true
            try {
                grant.checkActive()
                refresh(login)
            } catch (cancelled: kotlinx.coroutines.CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                feedback = "Änderung gespeichert. Der Kalender konnte nicht aktualisiert werden. Bitte erneut abrufen."
            }
        }
    }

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
        val draft = if (original == null) master else key(master, original) {
            val prepared by produceState<Result<DavDocument>?>(null) {
                value = withContext(Dispatchers.Default) { runCatching { requireNotNull(master).instance(original) } }
            }
            if (prepared == null) {
                AlertDialog(
                    onDismissRequest = ::closeEntryEditor, title = { Text("Serientermin wird geladen") },
                    text = { LinearProgressIndicator(Modifier.fillMaxWidth()) },
                    confirmButton = { TextButton(onClick = ::closeEntryEditor) { Text("Abbrechen") } }
                )
                return
            }
            prepared?.getOrNull()
        }
        if (original != null && draft == null) {
            LaunchedEffect(original) {
                editing = null
                selectedDay = null
                feedback = "Dieser Serientermin kann nicht sicher bearbeitet werden."
            }
            return
        }
        DavForm(kind, draft, busy, canWrite, feedback, defaults, original != null, ::closeEntryEditor) { fields ->
            val previous = editing
            if (kind == DavKind.Task) submitTask(active, previous, fields)
            else submitEvent(active, previous, original, fields)
        }
    }
    deleting?.let { row ->
        val original = selectedDay
        AlertDialog(onDismissRequest = { deleting = null }, title = {
            Text(when {
                kind == DavKind.Task -> taskDeletePrompt(steps.children(row).size)
                original != null -> "Nur diesen Termin löschen?"
                row.document.eventSeries -> "Ganze Serie löschen?"
                else -> "Eintrag löschen?"
            })
        },
            text = {
                val title = row.document.field(if (kind == DavKind.Contact) "FN" else "SUMMARY")
                val warning = if (kind == DavKind.Task && row.document.property("RRULE").isNotEmpty())
                    "\nAlle verbleibenden Wiederholungen werden gelöscht." else ""
                Text(title + warning)
            },
            confirmButton = {
                Button(enabled = canWrite, onClick = {
                    deleting = null
                    if (kind == DavKind.Task && active != null) submitTask(active, row, null)
                    else if (kind == DavKind.Event && active != null) submitEvent(active, row, original, null)
                    else if (kind == DavKind.Contact && active != null) runTask {
                        withContext(Dispatchers.IO) { book.delete(active, row) }
                        selectedDay = null
                        rows = emptyList()
                        refresh(active)
                    }
                }) { Text("Löschen") }
            },
            dismissButton = { TextButton(onClick = { deleting = null }) { Text("Abbrechen") } })
    }

    val source = discovering
    if (source != null) {
        AlertDialog(
            onDismissRequest = { discovering = null },
            title = { Text("Sammlungen suchen?") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Die DAV-Zugangsdaten werden an diesen Server gesendet. Die Auswahl wird erst nach Bestätigung und erfolgreichem Abruf gespeichert.")
                    Text(source.url)
                }
            },
            confirmButton = {
                TextButton(onClick = {
                    val grant = files.access ?: return@TextButton
                    if (discovering !== source || busy || switches.busy || tasks.writing) return@TextButton
                    discovering = null
                    val previous = saved
                    val status = feedback
                    runTask {
                        val result = withContext(Dispatchers.IO) {
                            val job = currentCoroutineContext().job
                            grant.checkActive()
                            check(Dav.load(context, account, kind) == previous)
                            if (previous == null) check(account in Vault.accounts(context))
                            book.choices(source, previous, kind) {
                                job.ensureActive()
                                grant.checkActive()
                            }
                        }
                        grant.checkActive()
                        if (saved == previous) {
                            choices = result
                            feedback = status
                        }
                    }
                }) { Text("Suchen") }
            },
            dismissButton = { TextButton(onClick = { discovering = null }) { Text("Abbrechen") } }
        )
    }

    val options = choices
    if (options != null) {
        DavCollectionDialog(account, options, switches, busy, { if (!busy) choices = null }) { action ->
            val grant = files.access ?: return@DavCollectionDialog
            if (choices !== options || saved != options.previous || busy || switches.busy || tasks.writing)
                return@DavCollectionDialog
            runTask {
                try {
                    val loaded = switches.submit(account, options.login, action) {
                        withContext(Dispatchers.IO) {
                            val job = currentCoroutineContext().job
                            book.select(context, account, options, action) {
                                job.ensureActive()
                                grant.checkActive()
                            }
                        }
                    } ?: return@runTask
                    grant.checkActive()
                    saved = loaded.login
                    url = ""
                    user = ""
                    password = ""
                    query = ""
                    duplicate = null
                    duplicates = false
                    participants = false
                    contactMail = null
                    closeEntryEditor()
                    date = LocalDate.now()
                    display(loaded)
                    listState.scrollToItem(0)
                } catch (cancelled: kotlinx.coroutines.CancellationException) {
                    throw cancelled
                } catch (_: Exception) {
                    feedback = if (action is DavAction.Create)
                        "Erstellung nicht bestätigt. Bitte vor einem neuen Versuch die Sammlungen erneut suchen und auf dem Server prüfen."
                    else "Sammlung konnte nicht geöffnet werden. Die bisherige Auswahl bleibt erhalten."
                    listState.scrollToItem(0)
                } finally {
                    choices = null
                }
            }
        }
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
                        choices = null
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

    fun confirmReview() {
        if (review == null || busy || listedReview !== review) return
        if (kind == DavKind.Event) events.confirm(review) else tasks.confirm(review)
    }

    if (kind == DavKind.Event && active != null && showCalendar) {
        AgendaScreen(
            active, rows, loadedCalendar == active, canWrite, busy,
            feedback.takeUnless { it == "1 Eintrag" || it == "${rows.size} Einträge" }.orEmpty(),
            review != null, if (review != null && listedReview === review) ::confirmReview else null,
            close = { if (!busy) showCalendar = false },
            refresh = { if (!busy && saved == active) runTask { refresh(active) } },
            newEvent = { fields ->
                if (canWrite && !busy && saved == active) {
                    defaults = fields
                    selectedDay = null
                    creating = true
                    feedback = ""
                }
            },
            edit = { row, original, remove ->
                if (canWrite && !busy && active == saved && rows.any { it === row } && row.editableIn(active)) {
                    selectedDay = original
                    defaults = emptyMap()
                    feedback = ""
                    if (remove) deleting = row else editing = row
                }
            },
            submit = { change -> submitEvent(active, change.item.row, null, change.fields, change) }
        )
        return
    }

    val whenKey = if (kind == DavKind.Task) "DUE" else "DTSTART"
    val zone = java.time.ZoneId.systemDefault()
    val filtered by key(active, rows, date, view, zone, query) {
        produceState(DavResults()) {
            value = withContext(Dispatchers.Default) {
                val context = currentCoroutineContext()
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
                if (kind == DavKind.Event && view != "Alle") {
                    val count = java.time.temporal.ChronoUnit.DAYS.between(start, until).toInt()
                    return@withContext agendaMatches(rows, List(count) { start.plusDays(it.toLong()) }, zone, query) {
                        context.ensureActive()
                    }
                }
                var incomplete = false
                val matching = rows.asSequence().flatMap { row ->
                    context.ensureActive()
                    if (view == "Alle") sequenceOf(DavMatch(row))
                    else row.document.days(start, until, onLimit = { incomplete = true }) { context.ensureActive() }
                        .asSequence().map { DavMatch(row, it) }
                }.filter { result ->
                    val doc = result.occurrence?.document ?: result.row.document
                    if (kind == DavKind.Contact) doc.matchesContact(query)
                    else kind.fields.keys.any { key -> doc.values(key).any { it.contains(query, true) } }
                }.take(10000)
                if (kind == DavKind.Task && view == "Alle") DavResults(matching.toList())
                else DavResults(matching.sortedBy { result ->
                    result.occurrence?.date?.toString().orEmpty() + (result.occurrence?.document ?: result.row.document)
                        .field(if (kind == DavKind.Contact) "FN" else whenKey).lowercase()
                }.toList(), incomplete)
            }
        }
    }
    val showSetup = active == null && !busy
    val showActions = active != null || feedback.isNotEmpty()
    val showRows = rows.isNotEmpty()
    val results = filtered.rows
    LazyColumn(Modifier.fillMaxSize().imePadding(), state = listState, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        item {
            Text(kind.label, style = MaterialTheme.typography.titleLarge)
            Text(account.email)
            if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (feedback.isNotEmpty()) Text(feedback)
            if (review != null) {
                if (kind == DavKind.Event) Text("Speicherung unklar. Bitte die neuesten Termine prüfen.")
                else Text("Ergebnis prüfen. Die Aufgabe oder einzelne Schritte wurden möglicherweise nur teilweise gespeichert.")
                if (listedReview === review) {
                    OutlinedButton(enabled = !busy, onClick = ::confirmReview) { Text("Ergebnis geprüft") }
                } else Text(if (kind == DavKind.Event) "Bitte den Kalender erneut abrufen." else "Bitte die Aufgaben erneut abrufen.")
            }
        }
        val login = active
        if (showSetup) {
            item {
                Text("DAV-Server per HTTPS eingeben und Sammlungen suchen oder direkt eine Sammlung verbinden.")
                OutlinedTextField(url, { url = it; choices = null; feedback = "" }, Modifier.fillMaxWidth(), singleLine = true,
                    label = { Text("Server- oder Sammlungs-URL") }, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri))
                OutlinedTextField(user, { user = it; choices = null; feedback = "" }, Modifier.fillMaxWidth(), singleLine = true,
                    label = { Text("DAV-Benutzername") })
                OutlinedTextField(password, { password = it; choices = null; feedback = "" }, Modifier.fillMaxWidth(), singleLine = true,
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
                Button(onClick = { if (valid()) discovering = DavLogin(url, user, password) },
                    enabled = ready && files.access != null) { Text("Sammlungen suchen") }
                TextButton(onClick = { if (valid()) propose(DavLogin(url, user, password)) }, enabled = ready) { Text("Direkt verbinden") }
            }
        }
        if (showActions) {
            item {
                if (login != null) {
                    Text(login.url)
                    if (login.url.endsWith('/')) {
                        val available = (!busy || readOnlyRefresh) && !tasks.writing && !switches.busy && files.access != null
                        OutlinedButton(enabled = available, onClick = {
                            if ((!busy || readOnlyRefresh) && saved == login && files.access != null) openOffline(login)
                        }) { Text("Offline-Kopie") }
                        if (hasCopy) Text("Zum Wechseln oder Löschen des Zugangs zuerst die Offline-Kopie entfernen.")
                    }
                    if (!login.url.endsWith('/')) {
                        Text("Zum Bearbeiten und für den Dateiaustausch muss die Sammlungsadresse mit / enden.")
                        OutlinedButton(enabled = !busy, onClick = { propose(login) }) { Text("Sammlungsadresse prüfen") }
                    }
                    if (kind == DavKind.Event) {
                        OutlinedButton(enabled = !busy && files.access != null, onClick = {
                            if (!busy && saved == login && files.access != null) showCalendar = true
                        }) { Text("Kalenderansicht") }
                    }
                    Button(enabled = canWrite, onClick = {
                        feedback = ""
                        selectedDay = null
                        defaults = if (kind == DavKind.Event && view != "Alle") {
                            mapOf("DTSTART" to "$date 09:00", "DTEND" to "$date 10:00")
                        } else emptyMap()
                        creating = true
                    }) { Text("Neu") }
                    if (kind == DavKind.Contact) {
                        TextButton(enabled = canWrite, onClick = { participants = true }) { Text("Aus E-Mails hinzufügen") }
                        TextButton(enabled = canWrite && rows.size > 1, onClick = { duplicates = true }) { Text("Duplikate finden") }
                    }
                    Button(onClick = {
                        if (busy || saved != login) return@Button
                        readOnlyRefresh = true
                        runTask {
                            try {
                                refresh(login)
                            } finally {
                                readOnlyRefresh = false
                            }
                        }
                    }, enabled = !busy) { Text("Abrufen") }
                    if (kind != DavKind.Task) DavFileButton(account, kind, login, files, canWrite)
                    OutlinedButton(enabled = !busy && !hasCopy && !tasks.writing && !switches.busy && files.access != null,
                        onClick = { if (!busy && !hasCopy && saved == login) discovering = login }) { Text("Sammlung wechseln") }
                }
                TextButton(enabled = !busy && !hasCopy, onClick = {
                    if (busy || hasCopy) return@TextButton
                    runTask {
                        withContext(Dispatchers.IO) { Dav.remove(context, account, kind) }
                        saved = null
                        loadedCalendar = null
                        listedReview = null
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
            if (filtered.incomplete) item {
                Text("Die gefilterte Ansicht ist unvollständig. Bitte auch die Ansicht „Alle“ prüfen.")
            }
            items(results) { match ->
                val row = match.row
                val occurrence = match.occurrence
                val doc = occurrence?.document ?: row.document
                if (kind == DavKind.Contact) ContactPreview(doc)
                if (kind == DavKind.Task && steps.parentUid(row) != null)
                    Text("Teilschritt", style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.primary)
                match.displayDate?.let { Text(it.toString(), style = MaterialTheme.typography.labelLarge) }
                Text(doc.field(if (kind == DavKind.Contact) "FN" else "SUMMARY"),
                    style = MaterialTheme.typography.titleMedium)
                kind.fields.forEach { (name, label) ->
                    if (name !in listOf("FN", "SUMMARY")) doc.values(name).forEach { value ->
                        if (name == "EMAIL" && validRecipient(value)) TextButton(onClick = { compose(value) }) { Text(value) }
                        else if (name in listOf("DTSTART", "DTEND") && match.item != null) {
                            Text("$label: " + match.item.moment(name))
                        } else if (name in listOf("DTSTART", "DTEND") && occurrence != null && doc === row.document) {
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
                if ((row.document.writable || kind == DavKind.Event && row.document.canEditOccurrence()) &&
                    runCatching { Dav.strong(row.etag); Dav.child(requireNotNull(login).url, row.href) }.isSuccess) {
                    if (kind == DavKind.Task && occurrence == null && login != null && steps.contains(row)) {
                        TaskControls(steps, row, canWrite,
                            status = { fields -> submitTask(login, row, fields) },
                            add = { parent ->
                                feedback = ""
                                defaults = mapOf(taskParentKey to parent)
                                creating = true
                            })
                    }
                    Row {
                        val series = if (kind == DavKind.Event) row.document.eventSeries else row.document.field("RRULE").isNotBlank()
                        val editLabel = if (kind == DavKind.Event) Modifier else Modifier.semantics {
                            contentDescription = doc.field(if (kind == DavKind.Contact) "FN" else "SUMMARY") + " bearbeiten"
                        }
                        val deleteLabel = if (kind != DavKind.Task) Modifier else Modifier.semantics {
                            contentDescription = doc.field("SUMMARY") + " löschen"
                        }
                        TextButton(modifier = editLabel, enabled = canWrite, onClick = {
                            if (kind != DavKind.Contact) feedback = ""
                            selectedDay = null
                            editing = row
                        }) {
                            Text(if (series) "Serie bearbeiten" else "Bearbeiten")
                        }
                        TextButton(modifier = deleteLabel, enabled = canWrite, onClick = { selectedDay = null; deleting = row }) {
                            Text(if (series) "Serie löschen" else "Löschen")
                        }
                    }
                    if (kind == DavKind.Event && occurrence != null && row.document.canEditOccurrence()) {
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
private fun DavForm(kind: DavKind, doc: DavDocument?, busy: Boolean, allowSave: Boolean, feedback: String,
                    defaults: Map<String, String>, single: Boolean, close: () -> Unit, save: (Map<String, String>) -> Unit) {
    val protectedDates = doc?.hasSeriesDates == true
    val fixedTimes = remember(doc) {
        if (protectedDates) doc?.canShiftSeriesClock() != true else doc?.writable == false
    }
    val fields = remember(kind, doc, defaults) { mutableStateMapOf<String, String>().apply {
        if (kind == DavKind.Task) putAll(taskFormValues(doc, defaults))
        else kind.fields.keys.forEach { name ->
            put(name, doc?.field(name) ?: defaults[name].orEmpty())
        }
    } }
    val scroll = rememberScrollState()
    LaunchedEffect(feedback) { if (feedback.isNotEmpty()) scroll.scrollTo(0) }
    AlertDialog(
        onDismissRequest = { if (!busy) close() },
        title = { Text(when {
            kind == DavKind.Task && doc != null -> "Aufgabe bearbeiten"
            kind == DavKind.Task && taskParentKey in fields -> "Neuer Schritt"
            kind == DavKind.Task -> "Neue Aufgabe"
            doc == null -> "Neuer Eintrag"
            else -> "Eintrag bearbeiten"
        }) },
        text = {
            Column(Modifier.verticalScroll(scroll)) {
                if (feedback.isNotBlank()) Text(feedback)
                Text("Datum: JJJJ-MM-TT, optional HH:mm. Z für UTC.")
                if (doc?.eventSeries == true || kind == DavKind.Task && doc?.property("RRULE")?.isNotEmpty() == true)
                    Text("Änderungen betreffen die ganze Serie.")
                if (protectedDates) Text(if (fixedTimes) "Bei diesen Ausnahmen bleiben Zeiten und Wiederholung fest."
                    else "Die Uhrzeiten können geändert werden. Startdatum und Wiederholung bleiben fest.")
                kind.fields.forEach { (key, label) ->
                    if (key == "RRULE" && single) return@forEach
                    if (key == "STATUS") {
                        Row {
                            val initial = doc != null && taskDone(doc)
                            val done = fields[key]?.let { it == "COMPLETED" } ?: initial
                            Checkbox(done, {
                                if (it == initial) fields.remove(key)
                                else fields[key] = if (it) "COMPLETED" else "NEEDS-ACTION"
                            }, enabled = !busy)
                            Text("Erledigt")
                        }
                    } else if (key == "RRULE" && (protectedDates || doc?.writable == false)) {
                        Text("Wiederholung: ${fields[key].orEmpty()}")
                    } else if (key == "RRULE") {
                        DavRepeat(fields[key].orEmpty(), !busy, fields["DTSTART"] ?: fields["DUE"].orEmpty()) {
                            fields[key] = it
                        }
                    } else {
                        val zone = doc?.property(key)?.substringBefore(':')?.split(';')
                            ?.firstOrNull { it.startsWith("TZID=", true) }?.substringAfter('=')
                        OutlinedTextField(fields[key].orEmpty(), { fields[key] = it }, Modifier.fillMaxWidth(),
                            label = { Text(if (zone == null) label else "$label ($zone)") },
                            enabled = !busy && when (key) {
                                "DTSTART" -> !fixedTimes
                                "DTEND" -> !fixedTimes && !(protectedDates && doc?.property("DTEND").isNullOrEmpty())
                                else -> true
                            }, singleLine = key !in listOf("NOTE", "DESCRIPTION"))
                    }
                }
                if (kind == DavKind.Task) TaskReminderField(doc, fields, !busy)
            }
        },
        confirmButton = { Button(enabled = !busy && allowSave, onClick = { save(fields.toMap()) }) { Text("Speichern") } },
        dismissButton = { TextButton(enabled = !busy, onClick = close) { Text("Abbrechen") } }
    )
}
