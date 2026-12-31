package org.schwier.leoposta

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.automirrored.filled.DriveFileMove
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import android.app.Application
import android.net.Uri
import android.provider.OpenableColumns
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.compose.viewModel
import kotlinx.coroutines.*
import java.text.DateFormat
import java.util.Date

internal enum class Page { Setup, Folders, Inbox, Reader, Write, Move }

internal fun Page.allowsDocument(uncertain: Boolean) = this == Page.Reader || (this == Page.Write && !uncertain)

@OptIn(ExperimentalCoroutinesApi::class)
private val draftIO = Dispatchers.IO.limitedParallelism(1)
private val diskScope = CoroutineScope(SupervisorJob() + draftIO)

internal class UiSession(application: Application) : AndroidViewModel(application) {
    private val offline = Offline(application)
    private val flags = OfflineFlags(application)
    private val store = DraftStore(application)
    private var replyFolder: String? = null
    private var replyUid: Long? = null
    private var hasDraft by mutableStateOf(false)
    var uncertain by mutableStateOf(false)
    var restoring by mutableStateOf(false)
    private var lastSave: Job? = null
    private var generation = 0
    private val preview = RelatedPreview()

    var cc by mutableStateOf("")
    var bcc by mutableStateOf("")
    var signature by mutableStateOf("")
    private var replyMessageId = ""
    private var replyReferences = ""

    var sender by mutableStateOf("")
    var senders by mutableStateOf<Senders?>(null)
    var richText by mutableStateOf(false)

    private fun snapshot() = Draft(to, subject, body, replyFolder, replyUid, uploads, uncertain,
        cc, bcc, replyMessageId, replyReferences, richText, sender)

    fun autosave() {
        val a = account ?: return
        if (page != Page.Write || sending || uncertain || restoring) return
        hasDraft = true
        val draft = snapshot()
        val version = generation
        lastSave?.cancel()
        lastSave = diskScope.launch {
            try {
                store.save(a, draft)
            } catch (_: Exception) {
                withContext(Dispatchers.Main) {
                    if (generation == version) feedback = "Entwurf konnte nicht gespeichert werden."
                }
            }
        }
    }

    private fun restore(a: Account, wanted: InboxOpen? = null, initialFolder: String? = null) {
        restoring = true
        val version = generation
        viewModelScope.launch {
            try {
                val (draft, savedSignature, identities) = withContext(draftIO) { Triple(store.read(a), store.signature(a), store.senders(a)) }
                if (version != generation) return@launch
                restoring = false
                signature = savedSignature
                senders = identities
                if (draft == null) {
                    if (initialFolder != null) {
                        folder = initialFolder
                        folders = listOf(folder)
                    }
                    refresh(wanted)
                } else {
                    sender = draft.sender
                    to = draft.to
                    cc = draft.cc
                    bcc = draft.bcc
                    replyMessageId = draft.messageId
                    replyReferences = draft.references
                    subject = draft.subject
                    body = draft.body
                    richText = draft.richText
                    uploads = draft.uploads
                    replyFolder = draft.folder
                    replyUid = draft.uid
                    uncertain = draft.uncertain
                    hasDraft = true
                    navigate(Page.Write)
                    feedback = "Lokaler Entwurf wiederhergestellt"
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                if (version == generation) {
                    restoring = false
                    feedback = "Entwurf konnte nicht geladen werden. Konto erneut öffnen."
                    draftBlocked = true
                }
            }
        }
    }

    private var draftBlocked = false

    fun finishDraft(delete: Boolean, reconcile: Boolean = false) {
        val a = account ?: return
        if (sending || busy || page != Page.Write) return
        val version = generation
        sending = true
        val draft = snapshot()
        viewModelScope.launch {
            try {
                withContext(draftIO) {
                    when {
                        delete -> store.delete(a)
                        reconcile -> store.reconcile(a)
                        !draft.uncertain -> store.save(a, draft)
                    }
                }
                if (version != generation) return@launch
                if (reconcile) {
                    uncertain = false
                    feedback = "Entwurf freigegeben. Zum Senden erneut bestätigen."
                } else {
                    if (delete) { clearDraft() }
                    selected = null
                    navigate(Page.Inbox)
                    refresh()
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                feedback = "Entwurf konnte nicht aktualisiert werden."
            } finally {
                sending = false
            }
        }
    }
    private val resolver = application.contentResolver
    var uploads by mutableStateOf(emptyList<Upload>())
    var parsed by mutableStateOf<ParsedMail?>(null)
    var attachments by mutableStateOf<List<Attachment>?>(null)
    var pickFile by mutableStateOf<(() -> Unit)?>(null)
    var saveFile by mutableStateOf<((String) -> Unit)?>(null)
    var pendingUri by mutableStateOf<Uri?>(null)
    private var download: Attachment? = null

    fun addUpload(file: Upload) {
        if (page != Page.Write || sending) return
        if (uploadFits(uploads.size, uploads.sumOf { it.bytes.size }, file.bytes.size)) {
            uploads = uploads + file
            autosave()
        } else feedback = "Maximal 8 Anhänge mit insgesamt 1 MiB."
    }

    fun showAttachments() {
        parsed?.let { msg ->
            attachments = msg.files.mapIndexed { i, file -> Attachment(i, file.name, file.bytes.size) }
            return
        }
        val a = account ?: return
        val source = folder
        val uid = selected?.uid ?: return
        runMail({ Mail.attachments(a, source, uid) }) { attachments = it }
    }

    fun chooseDownload(file: Attachment) {
        download = file
        saveFile?.invoke(file.name.substringAfterLast('/').take(128).ifBlank { "Anhang" })
    }

    fun processDocument(uri: Uri) {
        pendingUri = null
        if (uri.scheme != "content" || busy || sending || !page.allowsDocument(uncertain)) return
        val a = account ?: return
        if (page == Page.Write) {
            runMail({
                val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)
                    ?.use { if (it.moveToFirst()) it.getString(0) else null } ?: "Anhang"
                Mail.upload(name, requireNotNull(resolver.openInputStream(uri)))
            }, "Datei nicht lesbar oder größer als 1 MiB.") { addUpload(it) }
        } else if (page == Page.Reader) {
            val source = folder
            val uid = selected?.uid ?: return
            val file = download ?: return
            val sourceFiles = parsed?.files
            download = null
            runMail({
                requireNotNull(resolver.openOutputStream(uri, "wt")).use {
                    if (sourceFiles != null) Mail.writeFile(sourceFiles, file.index, it)
                    else Mail.download(a, source, uid, file.index, it)
                }
            }, "Speichern fehlgeschlagen. Die Datei ist möglicherweise unvollständig.") { feedback = "Anhang gespeichert" }
        }
    }

    var account by mutableStateOf<Account?>(null)
    var page by mutableStateOf(Page.Inbox)
    var folder by mutableStateOf("INBOX")
    var folders by mutableStateOf(listOf("INBOX"))
    var letters by mutableStateOf(emptyList<Letter>())
    var selected by mutableStateOf<Letter?>(null)
    var content by mutableStateOf("")
    private var searching = false
    private var filterText by mutableStateOf("")
    var query: String
        get() = filterText
        set(value) {
            if (value == filterText) return
            if (searching) {
                request?.cancel()
                searching = false
                busy = false
                feedback = ""
            }
            filterText = value
        }
    var feedback by mutableStateOf("")
    var busy by mutableStateOf(false)
    var sending by mutableStateOf(false)
    var moving by mutableStateOf(false)
    var to by mutableStateOf("")
    var subject by mutableStateOf("")
    var body by mutableStateOf("")
    private var request: Job? = null

    fun navigate(next: Page) {
        request?.cancel()
        searching = false
        busy = false
        feedback = ""
        page = next
    }

    private fun <T> runMail(
        operation: suspend () -> T,
        failure: String = "Aktion fehlgeschlagen. Verbindung und Kontodaten prüfen.",
        search: Boolean = false,
        success: (T) -> Unit
    ) {
        if (busy) return
        searching = search
        busy = true
        feedback = ""
        request = viewModelScope.launch {
            try {
                val result = withContext(Dispatchers.IO) { operation() }
                ensureActive()
                searching = false
                busy = false
                success(result)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (e: Exception) {
                ensureActive()
                searching = false
                busy = false
                moving = false
                feedback = when (e) {
                    is FolderPageUnavailable -> "Diese Seite ist offline nicht vollständig verfügbar. Bitte Verbindung herstellen."
                    is BodyUnavailable -> "Nachricht nicht offline verfügbar. Bitte Verbindung herstellen."
                    is MailCopyDamage -> "Offline-Kopie nicht lesbar. Unter „Offline lesen“ prüfen."
                    else -> failure
                }
            }
        }
    }

    var alertSurface = false
    var pendingSelection: () -> Boolean = { false }

    fun openAlert(target: AlertTarget, work: InboxWork) {
        val undo = undoToken != null && feedback.isNotEmpty()
        val inboxAction = work.working || pendingSelection() ||
            (account?.let { work.belongs(it, folder) } == true && work.canUndo())
        if (!canNavigateAlert(page, account == null || alertSurface, busy, sending, moving, restoring, undo, inboxAction)) {
            android.widget.Toast.makeText(getApplication(), "Neue E-Mail · Aktuelle Ansicht bleibt geöffnet.",
                android.widget.Toast.LENGTH_SHORT).show()
            return
        }
        switchTo(target.account, initialFolder = target.folder)
    }

    fun switchTo(next: Account?, wanted: Letter? = null, inboxLimit: Int = 100, initialFolder: String = "INBOX") {
        if (sending) return
        undoToken = null
        headerText = null
        order = FolderOrder(limit = inboxLimit.coerceIn(100, 5000))
        hasMore = false
        serverQuery = ""
        navigate(if (next == null) Page.Setup else Page.Inbox)
        generation++
        preview.clear()
        draftBlocked = false
        restoring = false
        account = next
        senders = null
        signature = ""
        pendingUri = null
        download = null
        parsed = null
        attachments = null
        folder = "INBOX"
        folders = listOf(folder)
        query = ""
        selected = null
        content = ""
        letters = emptyList()
        clearDraft()
        if (next != null) restore(next, wanted?.let { InboxOpen(next, it.uid) }, initialFolder)
    }

    var headerText by mutableStateOf<String?>(null)
    private var order by mutableStateOf(FolderOrder())
    val oldest get() = order.oldest
    var hasMore by mutableStateOf(false)
        private set
    var serverQuery by mutableStateOf("")

    fun editFolder(source: String?, name: String?) {
        val a = account ?: return
        runMail({
            when {
                source == null -> Mailboxes.create(a, requireNotNull(name))
                name == null -> { Mailboxes.removeEmpty(a, source); "INBOX" }
                else -> Mailboxes.rename(a, source, name)
            }
        }, "Ordner konnte nicht geändert werden. Systemordner sind geschützt. Nur leere Ordner lassen sich löschen.") {
            if (source == folder) {
                folder = it
                order = FolderOrder()
                hasMore = false
                letters = emptyList()
            }
            showFolders()
        }
    }

    fun changeRead(letter: Letter) {
        val a = account ?: return
        val source = folder
        runMail({ flags.change(a, source, listOf(letter.uid), InboxChange.Unread) }) { result ->
            if (letter.uid in result.applied) {
                letters = letters.map { if (it.uid == letter.uid) it.copy(read = false) else it }
                navigate(Page.Inbox)
            }
            feedback = result.description()
        }
    }

    fun headers(letter: Letter) {
        parsed?.let { headerText = it.headers; return }
        val a = account ?: return
        val source = folder
        runMail({ Mailboxes.headers(a, source, letter.uid) }) { headerText = it }
    }

    fun fileSelected(role: String) {
        val a = account ?: return
        val source = folder
        val uid = selected?.uid ?: return
        if (busy) return
        moving = true
        runMail({
            val target = Mailboxes.special(a, role)
            if (target == source && role == "Trash") Mailboxes.expungeTrash(a, source, uid)
            else Mail.move(a, source, uid, target)
        }, "Aktion fehlgeschlagen. Zielordner und Verbindung prüfen.") {
            moving = false
            letters = letters.filterNot { it.uid == uid }
            selected = null
            navigate(Page.Inbox)
            feedback = if (role == "Trash") "Gelöscht" else "Archiviert"
        }
    }

    fun searchServer() {
        searchServer(Mailboxes::find)
    }

    internal fun searchServer(
        lookup: (Account, String, String, () -> Unit) -> List<Letter>
    ): Job? {
        val a = account ?: return null
        val source = folder
        val term = query.trim()
        if (busy || term.isEmpty()) return null
        runMail({
            val job = currentCoroutineContext().job
            val found = lookup(a, source, term) { job.ensureActive() }
            job.ensureActive()
            flags.searchResults(a, source, found)
        }, search = true) {
            letters = it
            hasMore = false
            serverQuery = term
            query = ""
            feedback = "Serverergebnisse für „$term“ · bis zu 500 Nachrichten"
        }
        return request
    }

    fun refresh() = refresh(null)

    fun completeFolder() {
        if (page == Page.Inbox && !busy && !restoring && preview.take(generation, folder)) refresh()
    }

    fun toggleOrder() {
        if (busy || restoring || sending || moving || page != Page.Inbox) return
        val next = order.switched()
        if (serverQuery.isNotEmpty()) order = next else refresh(null, next)
    }

    fun loadMore() {
        if (!hasMore || busy || restoring || sending || moving || page != Page.Inbox || serverQuery.isNotEmpty()) return
        refresh(null, order.more())
    }

    private fun refresh(wanted: InboxOpen?, requested: FolderOrder = order) {
        val a = account ?: return
        if (busy) return
        preview.clear()
        val source = folder
        fun readWindow() = offline.headers(a, source, requested.requestSize, requested.oldest)
        var ruleFailure = false
        var pending = ""
        runMail({
            val rows = readWindow()
            val filtered = if (source != "INBOX" || rows.cached) rows else try {
                if (MailRules.process(getApplication(), a, rows.value.latest())) readWindow() else rows
            } catch (_: Exception) {
                ruleFailure = true
                rows
            }
            flags.sync(a, source, filtered.forFlags(requested)).also { pending = flags.status(a, source) }
        }) {
            if (ruleFailure) feedback = "Filter konnten nicht vollständig angewendet werden."
            serverQuery = ""
            order = requested
            hasMore = requested.hasMore(it.value)
            letters = requested.rows(it.value)
            if (wanted != null && page == Page.Inbox && a == account && folder == source) {
                val row = wanted.resolve(account, source, letters)
                if (row != null) open(row) else feedback = "Nachricht nicht mehr im Posteingang"
                return@runMail
            }
            if (it.cached) feedback = "Offline · gespeicherte Ansicht"
            if (pending.isNotEmpty()) feedback = listOf(feedback, pending).filter(String::isNotEmpty).joinToString(" · ")
        }
    }

    fun chooseFolder(name: String) {
        navigate(Page.Inbox)
        folder = name
        serverQuery = ""
        order = FolderOrder()
        hasMore = false
        query = ""
        letters = emptyList()
        refresh()
    }

    fun beginMailCopy(): List<String> {
        val choices = folders
        navigate(Page.Inbox)
        preview.set(generation, folder)
        hasMore = false
        letters = emptyList()
        selected = null
        parsed = null
        content = ""
        attachments = null
        headerText = null
        download = null
        query = ""
        serverQuery = ""
        folders = listOf("INBOX")
        return choices
    }

    fun showFolders(move: Boolean = false) {
        val a = account ?: return
        navigate(if (move) Page.Move else Page.Folders)
        runMail({ offline.folders(a).value }) { folders = (listOf("INBOX") + it).distinct() }
    }

    fun openRelated(source: String, letter: Letter) {
        if (busy || sending || moving) return
        if (source != folder) {
            folder = source
            query = ""
            serverQuery = ""
            order = FolderOrder()
            hasMore = false
            letters = listOf(letter)
            preview.set(generation, source)
        }
        open(letter)
    }

    fun open(letter: Letter) {
        val a = account ?: return
        val source = folder
        navigate(Page.Reader)
        selected = letter
        headerText = null
        content = ""
        parsed = null
        attachments = null
        runMail({ offline.message(a, source, letter.uid).also { flags.opened(a, source, letter.uid, it.cached) } }) {
            parsed = it.value
            selected = letter.copy(read = true)
            content = it.value.text
            if (it.cached) feedback = "Offline · Lesestatus zum Abgleich gespeichert"
            letters = letters.map { row -> if (row.uid == letter.uid) row.copy(read = true) else row }
        }
    }

    fun star(letter: Letter) {
        val a = account ?: return
        val source = folder
        val updated = letter.copy(starred = !letter.starred)
        val action = if (updated.starred) InboxChange.Star else InboxChange.Unstar
        runMail({ flags.change(a, source, listOf(letter.uid), action) }) { result ->
            if (letter.uid in result.applied) {
                letters = letters.map { if (it.uid == letter.uid) it.copy(starred = updated.starred) else it }
                if (selected?.uid == letter.uid) selected = updated
            }
            feedback = result.description()
        }
    }

    fun moveTo(target: String) {
        val a = account ?: return
        val source = folder
        val uid = selected?.uid ?: return
        if (busy) return
        moving = true
        runMail({ Mail.move(a, source, uid, target) }) {
            moving = false
            letters = letters.filterNot { it.uid == uid }
            selected = null
            navigate(Page.Inbox)
            feedback = "Verschoben nach $target"
        }
    }

    private fun clearDraft() {
        richText = false
        sender = ""
        hasDraft = false
        cc = ""
        bcc = ""
        replyMessageId = ""
        replyReferences = ""
        uncertain = false
        replyFolder = null
        replyUid = null
        uploads = emptyList()
        to = ""
        subject = ""
        body = ""
    }

    fun saveSenders(profile: Senders, chosen: String) {
        val a = account ?: return
        if (sending || busy || uncertain || armored) return
        runMail({ store.setSenders(a, profile) }, "Absender konnte nicht gespeichert werden.") {
            senders = profile
            sender = chosen
            autosave()
        }
    }

    fun updateSignature(text: String) {
        val a = account ?: return
        if (sending || uncertain || busy) return
        runMail({ store.setSignature(a, text) }, "Signatur konnte nicht gespeichert werden.") {
            signature = text
            feedback = "Signatur für neue Nachrichten gespeichert."
        }
    }

    fun write(reply: Letter?, replyAll: Boolean = false, forward: Boolean = false, contact: String? = null) {
        if (restoring || sending) return
        if (draftBlocked) {
            feedback = "Entwurf gesperrt. Konto erneut öffnen."
            return
        }
        val a = account ?: return
        if (hasDraft) {
            navigate(Page.Write)
            feedback = "Vorhandener Entwurf geöffnet"
            return
        }
        val source = folder
        val initial = composeFields(a.email, reply, content, signature, replyAll, forward, senders ?: Senders(a.email))
        fun begin(files: List<Upload>) {
            selected = reply
            clearDraft()
            if (reply != null && !forward) {
                sender = senders?.forReply(reply.to, reply.cc) ?: a.email
                replyFolder = source
                replyUid = reply.uid
                replyMessageId = reply.messageId
                replyReferences = reply.references
            }
            to = contact ?: initial.to
            cc = initial.cc
            subject = initial.subject
            body = initial.body
            uploads = files
            navigate(Page.Write)
            if (reply != null || contact != null) autosave()
        }
        if (reply != null && forward) {
            runMail({ Mail.forwardFiles(a, source, reply.uid) },
                "Anhänge nicht verfügbar oder zu groß. Weiterleitung gestoppt.") { begin(it) }
        } else begin(emptyList())
    }

    var undoToken by mutableStateOf<String?>(null)
    var delaySend by mutableStateOf(true)

    val cms get() = body.contains("S/MIME", true) && Smime.protectedBody(body)
    val armored get() = cms || body.trimStart().startsWith("-----BEGIN PGP MESSAGE-----")

    fun schedule(due: Long) {
        if (cms) return
        val a = account ?: return
        if (sending || busy || uncertain || restoring || page != Page.Write) return
        val draft = snapshot()
        if (recipients(to, cc, bcc) == null || subject.any(Char::isISOControl)) return
        val version = generation
        sending = true
        viewModelScope.launch {
            try {
                val token = withContext(draftIO) {
                    Outbox.queueFromCompose(getApplication(), a, draft, due)
                }
                if (version != generation) return@launch
                clearDraft()
                selected = null
                navigate(Page.Inbox)
                feedback = "Versand geplant für " + DateFormat.getDateTimeInstance().format(Date(due))
                undoToken = token
            } catch (e: CancellationException) { throw e }
            catch (_: Exception) { feedback = "Status unklar. Geplanten Versand und Entwurf prüfen." }
            finally { sending = false }
        }
    }

    fun undo() {
        val a = account ?: return
        val token = undoToken ?: return
        val version = generation
        undoToken = null
        runMail({
            Outbox.undo(getApplication(), a, token)
        }, "Nicht zurückgenommen. Geplanten Versand und Gesendet prüfen.") {
            if (version == generation) restore(a)
        }
    }

    fun send() {
        if (cms && !Smime.readyFor(body, account?.email.orEmpty(), to.trim())) {
            feedback = "S/MIME erfordert eine neue Freigabe. Bitte den geschützten Text neu erstellen."
            return
        }
        if (delaySend && !cms) { schedule(System.currentTimeMillis() + 30_000L); return }
        val a = account ?: return
        if (busy || sending || uncertain || restoring || page != Page.Write) return
        if (recipients(to, cc, bcc) == null || subject.any { it.isISOControl() }) {
            feedback = "Empfänger und Betreff prüfen."
            return
        }
        val draft = snapshot()
        val files = uploads
        val recipient = to.trim()
        val title = subject
        val message = body
        val version = generation
        sending = true
        feedback = ""
        viewModelScope.launch {
            try {
                val uid = draft.uid
                val source = draft.folder
                withContext(draftIO) { store.beginSend(a, draft) }
                uncertain = true
                val sentFolder = folders.firstOrNull { it.equals("Sent", true) || it.equals("Gesendet", true) }
                val copied = withContext(Dispatchers.IO) {
                    Mail.send(a, recipient, title, message, source, uid, sentFolder, uploads = files,
                        cc = draft.cc, bcc = draft.bcc, replyMessageId = draft.messageId.ifBlank { null },
                        references = draft.references, richText = draft.richText,
                        profile = store.senders(a), sender = draft.sender)
                }
                withContext(draftIO) { store.delete(a) }
                if (version != generation) return@launch
                clearDraft()
                selected = null
                navigate(Page.Inbox)
                feedback = if (copied) "Nachricht gesendet" else "Gesendet, aber die Kopie fehlt."
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                feedback = if (uncertain) "Versand unklar. Bitte „Gesendet“ prüfen."
                    else "Versand gestoppt. Entwurf konnte nicht gesichert werden."
            } finally {
                sending = false
            }
        }
    }
}

@Composable
internal fun Leoposta(
    accounts: List<Account>, save: (AccountAddition) -> Unit, remove: (Account) -> Unit,
    monitoring: Boolean, toggle: () -> Unit, alerts: AlertLaunch? = null
) {
    val session = viewModel<UiSession>()
    val ticket = alerts?.ticket
    val inboxWork = viewModel<InboxWork>()
    LaunchedEffect(accounts, ticket) {
        if (ticket != null) {
            val target = try {
                withContext(Dispatchers.IO) { MailAlerts.consume(session.getApplication(), ticket, accounts) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                null
            }
            if (alerts.finish(ticket) && target != null) session.openAlert(target, inboxWork)
        }
        if ((session.account == null && accounts.isNotEmpty()) || session.account != null && session.account !in accounts) session.switchTo(accounts.firstOrNull())
    }
    var tools by remember { mutableStateOf(false) }
    val colors = if (isSystemInDarkTheme()) darkColorScheme(primary = Color(0xffa4c8ff), primaryContainer = Color(0xff173e70))
        else lightColorScheme(primary = Color(0xff155db6), primaryContainer = Color(0xffd9e9ff), surface = Color(0xfffafbff))
    MaterialTheme(colorScheme = colors) {
        Surface(Modifier.fillMaxSize()) {
            if (tools) {
                AccountTools(accounts, { tools = false; save(it); session.switchTo(it.account) }, { tools = false })
            } else if (session.page == Page.Setup || accounts.isEmpty()) {
                Setup(accounts, { session.navigate(Page.Inbox) }, { tools = true }) {
                    save(AccountAddition(it))
                    session.switchTo(it)
                }
            } else {
                session.account?.let { active ->
                    if (session.restoring) Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator()
                    } else key(active) { Mailbox(session, active, accounts, remove, monitoring, toggle) { tools = true } }
                }
            }
        }
    }
}

@Composable
private fun Setup(accounts: List<Account>, cancel: () -> Unit, tools: () -> Unit, save: (Account) -> Unit) {
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var imap by remember { mutableStateOf("") }
    var smtp by remember { mutableStateOf("") }
    var imapTls by remember { mutableStateOf(true) }
    var smtpTls by remember { mutableStateOf(true) }
    var incoming by remember { mutableStateOf("993") }
    var outgoing by remember { mutableStateOf("465") }
    var error by remember { mutableStateOf("") }
    BackHandler(accounts.isNotEmpty(), cancel)
    Column(
        Modifier.safeDrawingPadding().imePadding().fillMaxWidth().verticalScroll(rememberScrollState()).padding(24.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp)
    ) {
        if (accounts.isNotEmpty()) TextButton(cancel) { Text("Abbrechen") }
        Surface(shape = RoundedCornerShape(18.dp), color = MaterialTheme.colorScheme.primary) {
            Icon(Icons.Default.Email, null, Modifier.padding(14.dp).size(34.dp))
        }
        Text("Leoposta", style = MaterialTheme.typography.headlineLarge, fontWeight = FontWeight.Bold)
        Text("Konto hinzufügen", style = MaterialTheme.typography.titleLarge)
        TextButton(tools) { Text("Import, Export & Kontostatus") }
        Field("E-Mail-Adresse", email, {
            if (email.isNotBlank() && !email.trim().equals(it.trim(), true)) {
                password = ""
                if (!email.substringAfter('@').equals(it.substringAfter('@'), true)) {
                    imap = ""
                    smtp = ""
                    incoming = "993"
                    outgoing = "465"
                    imapTls = true
                    smtpTls = true
                }
            }
            email = it
        }, KeyboardType.Email)
        OutlinedTextField(password, { password = it }, Modifier.fillMaxWidth(),
            label = { Text("Passwort") }, singleLine = true,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            visualTransformation = PasswordVisualTransformation())
        key(email) {
            ProviderControls(email.trim()) {
                imap = it.imap
                smtp = it.smtp
                incoming = it.imapPort.toString()
                outgoing = it.smtpPort.toString()
                imapTls = it.imapTls
                smtpTls = it.smtpTls
                error = ""
            }
        }
        Text("Server mit TLS", style = MaterialTheme.typography.titleMedium)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Field("IMAP-Server", imap, { imap = it }, modifier = Modifier.weight(1f))
            Field("Port", incoming, { incoming = it }, KeyboardType.Number, Modifier.width(92.dp))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Field("SMTP-Server", smtp, { smtp = it }, modifier = Modifier.weight(1f))
            Field("Port", outgoing, { outgoing = it }, KeyboardType.Number, Modifier.width(92.dp))
        }
        TransportChoice("IMAP", imapTls) {
            imapTls = it
            if (incoming in listOf("143", "993")) incoming = if (it) "993" else "143"
        }
        TransportChoice("SMTP", smtpTls) {
            smtpTls = it
            if (outgoing in listOf("465", "587")) outgoing = if (it) "465" else "587"
        }
        if (error.isNotEmpty()) Text(error, color = MaterialTheme.colorScheme.error)
        Button(onClick = {
            val account = try {
                manualAccount(accounts, email, password, imap, smtp, incoming, outgoing, imapTls, smtpTls)
            } catch (problem: ManualAccountError) {
                error = problem.detail
                return@Button
            }
            try {
                save(account)
            } catch (_: Exception) {
                error = "Konto konnte nicht gespeichert werden."
            }
        }, modifier = Modifier.fillMaxWidth().heightIn(min = 52.dp)) { Text("Konto speichern") }
    }
}

@Composable
private fun Field(label: String, value: String, update: (String) -> Unit,
                  type: KeyboardType = KeyboardType.Text, modifier: Modifier = Modifier.fillMaxWidth()) {
    OutlinedTextField(value, update, modifier, label = { Text(label) }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = type))
}

@Composable
private fun Action(icon: ImageVector, label: String, enabled: Boolean = true, click: () -> Unit) {
    IconButton(onClick = click, enabled = enabled) { Icon(icon, label) }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun Mailbox(
    s: UiSession, a: Account, accounts: List<Account>, remove: (Account) -> Unit,
    monitoring: Boolean, toggle: () -> Unit, accountTools: (() -> Unit)? = null
) {
    var combined by remember { mutableStateOf(false) }
    if (combined) {
        CombinedInbox(accounts, { combined = false }) { owner, row, window ->
            combined = false
            s.switchTo(owner, row, window)
        }
        return
    }
    val files = viewModel<DavFileSession>()
    val access = files.access
    var copyFolders by remember(a, access) { mutableStateOf<List<String>?>(null) }
    val choices = copyFolders
    if (choices != null && access != null) {
        key(a, access) {
            OfflineCopy(a, choices, access) {
                copyFolders = null
                s.showFolders()
            }
        }
        return
    }
    var scheduled by remember { mutableStateOf(false) }
    if (scheduled) {
        ScheduleScreen(a) { scheduled = false }
        return
    }
    var rules by remember { mutableStateOf(false) }
    if (rules) {
        RulesScreen(a, s.folders) { rules = false }
        return
    }
    var proposedContact by remember(a) { mutableStateOf<DavAddress?>(null) }
    val contactEdits = viewModel<ContactEditSession>()
    var dav by remember { mutableStateOf(contactEdits.current != null) }
    var collection by remember { mutableStateOf(DavKind.Contact) }
    val target = files.target
    if (target != null) {
        val client = viewModel<DavClient>()
        DavFileScreen(a, target, files, remote = client::files, onClose = {
            proposedContact = null
            collection = target.kind
            dav = true
            files.close(target)
        })
        return
    }
    if (dav) {
        BackHandler { dav = false }
        DavScreen(a, { dav = false }, proposedContact, collection, related = { hit ->
            if (!dav || !canOpenContactMail(s.page, a, s.account, s.busy || s.sending || s.moving || s.restoring)) {
                false
            } else {
                dav = false
                s.openRelated(hit.folder, hit.letter)
                true
            }
        }) { recipient ->
            dav = false
            s.write(null, contact = recipient)
        }
        return
    }
    var confirm by remember { mutableStateOf(false) }
    val listState = key(a, s.folder, s.query, s.serverQuery, s.oldest) { rememberLazyListState() }
    val letter = s.selected
    val frame = remember(s.letters, s.query, s.serverQuery, s.oldest) {
        MailFrame(s.letters, s.query, s.serverQuery, s.oldest)
    }
    val ordered = frame.rows
    val selection = remember(a, s.folder, s.query, s.serverQuery, s.oldest) { InboxSelection() }
    if (s.page != Page.Inbox) SideEffect { selection.clear() }
    var confirmDelete by remember(a, s.folder, s.page, letter?.uid) { mutableStateOf(false) }
    var panel by remember(a, s.folder, s.page) { mutableStateOf<MailDialog?>(null) }
    val search = remember { FocusRequester() }
    var typing by remember(s.page) { mutableStateOf(false) }
    var focusSearch by remember(a, s.folder) { mutableStateOf(false) }
    fun back() {
        if (s.sending || s.moving || (s.busy && s.page == Page.Write)) return
        when (s.page) {
            Page.Write -> confirm = true
            Page.Move -> s.navigate(Page.Reader)
            else -> s.navigate(Page.Inbox)
        }
    }
    BackHandler(s.page != Page.Inbox) { back() }
    if (confirm) {
        val discard = s.page == Page.Write
        AlertDialog(
            onDismissRequest = { confirm = false },
            title = { Text(if (discard) "Entwurf verwerfen?" else "Konto vom Gerät entfernen?") },
            text = { Text(if (discard) "Deine Eingaben gehen verloren." else "${a.email}\nLokale Entwürfe, geplante Nachrichten, gespeicherte Schlüssel und Offline-Kopien werden gelöscht.") },
            confirmButton = {
                TextButton({
                    confirm = false
                    if (discard) {
                        s.finishDraft(delete = true)
                    } else {
                        try {
                            remove(a)
                            s.switchTo(accounts.firstOrNull { it != a })
                        } catch (_: Exception) {
                            s.feedback = "Konto konnte nicht entfernt werden."
                        }
                    }
                }) { Text(if (discard) "Verwerfen" else "Entfernen") }
            },
            dismissButton = {
                if (discard) TextButton({ confirm = false; s.finishDraft(delete = false) }) {
                    Text("Behalten")
                } else TextButton({ confirm = false }) { Text("Abbrechen") }
            }
        )
    }

    DisposableEffect(s, panel, confirm, confirmDelete) {
        s.alertSurface = panel == null && !confirm && !confirmDelete
        onDispose { s.alertSurface = false }
    }
    panel?.let { MailOptions(it, s, a, monitoring, toggle) { next -> panel = next } }
    MailKeyboard(s, a, frame, selection,
        search = {
            if (s.page != Page.Inbox) s.navigate(Page.Inbox)
            focusSearch = true
        },
        typing = { typing },
        blocked = { panel != null || confirm || confirmDelete || dav || combined || copyFolders != null || scheduled || rules },
        back = { back() }, show = { panel = it }, delete = { confirmDelete = true })
    Scaffold(
        modifier = Modifier.imePadding().previewMailKeys(),
        topBar = {
            TopAppBar(
                title = {
                    Column {
                        Text(when (s.page) {
                            Page.Folders -> "Konten & Ordner"
                            Page.Move -> "Verschieben nach"
                            Page.Reader -> "Nachricht"
                            Page.Write -> "Neue Nachricht"
                            else -> folderLabel(s.folder)
                        }, maxLines = 1, overflow = TextOverflow.Ellipsis, style = MaterialTheme.typography.titleLarge)
                        Text(a.email, style = MaterialTheme.typography.labelMedium,
                            color = MaterialTheme.colorScheme.primary, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                },
                navigationIcon = {
                    if (s.page == Page.Inbox) Action(Icons.Default.Menu, "Konten und Ordner") { s.showFolders() }
                    else Action(Icons.Default.Close, "Zurück", !s.sending) { back() }
                },
                actions = {
                    when (s.page) {
                        Page.Inbox -> {
                            Action(if (s.oldest) Icons.Default.ArrowUpward else Icons.Default.ArrowDownward,
                                if (s.oldest) "Neueste zuerst" else "Älteste zuerst",
                                !s.busy && !s.restoring && !s.sending && !s.moving) { s.toggleOrder() }
                            Action(Icons.Default.Refresh, "Aktualisieren", !s.busy) { s.refresh() }
                        }
                        Page.Reader -> if (letter != null) {
                            Star(letter, s)
                            Action(Icons.AutoMirrored.Filled.DriveFileMove, "Verschieben", !s.busy) { s.showFolders(true) }
                        }
                        Page.Write -> {
                            val enabled = s.sendEnabled()
                            if (!s.cms) LaterButton(s, enabled)
                            TextButton({ s.send() }, enabled = enabled) { Text("Senden") }
                        }
                        else -> Unit
                    }
                }
            )
        },
        floatingActionButton = {
            if (s.page == Page.Inbox) ExtendedFloatingActionButton(onClick = { s.write(null) }) {
                Icon(Icons.Default.Edit, null)
                Spacer(Modifier.width(12.dp))
                Text("Schreiben")
            }
        }
    ) { padding ->
        Column(Modifier.padding(padding).fillMaxSize()) {
            if (s.busy || s.sending) LinearProgressIndicator(Modifier.fillMaxWidth())
            if (s.feedback.isNotEmpty()) Surface(color = MaterialTheme.colorScheme.secondaryContainer) {
                Row(Modifier.fillMaxWidth().padding(start = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(s.feedback, Modifier.weight(1f))
                    if (s.undoToken != null && s.page == Page.Inbox) {
                        TextButton({ s.undo() }, enabled = !s.busy) { Text("Zurücknehmen") }
                    }
                    Action(Icons.Default.Close, "Hinweis schließen") { s.feedback = "" }
                }
            }
            when (s.page) {
                Page.Folders, Page.Move -> LazyColumn {
                    if (s.page == Page.Folders) {
                        if (accounts.size > 1) item {
                            ListItem(headlineContent = { Text("Alle Posteingänge") },
                                leadingContent = { Icon(Icons.Default.AllInbox, null) },
                                modifier = Modifier.clickable { combined = true })
                        }
                        items(accounts) { account ->
                            ListItem(
                                headlineContent = { Text(account.email) },
                                leadingContent = { Icon(Icons.Default.AccountCircle, null) },
                                trailingContent = { if (account == a) Icon(Icons.Default.Check, "Aktiv") },
                                modifier = Modifier.clickable { s.switchTo(account) }
                            )
                        }
                        item {
                            TextButton({ s.navigate(Page.Setup) }, Modifier.padding(horizontal = 12.dp)) {
                                Text("Konto hinzufügen")
                            }
                        }
                        if (accountTools != null) item {
                            TextButton(accountTools, Modifier.padding(horizontal = 12.dp), enabled = !s.busy && access != null) {
                                Text("Kontostatus")
                            }
                        }
                        item {
                            ListItem(headlineContent = { Text("Kalender & Kontakte") },
                                leadingContent = { Icon(Icons.Default.CalendarMonth, null) },
                                modifier = Modifier.clickable { proposedContact = null; dav = true })
                            ListItem(headlineContent = { Text("Geplanter Versand") },
                                leadingContent = { Icon(Icons.Default.ScheduleSend, null) },
                                modifier = Modifier.clickable { scheduled = true })
                            ListItem(headlineContent = { Text("Filterregeln") },
                                leadingContent = { Icon(Icons.Default.FilterList, null) },
                                modifier = Modifier.clickable { rules = true })
                            MonitorSettings(a, s.folders, monitoring, toggle)
                            ListItem(headlineContent = { Text("Offline lesen") },
                                leadingContent = { Icon(Icons.Default.CloudDownload, null) },
                                modifier = Modifier.clickable(enabled = !s.busy && access != null) {
                                    copyFolders = s.beginMailCopy()
                                })
                            FolderEditor(s)
                            HorizontalDivider()
                        }
                    }
                    items(s.folders) { name ->
                        if (s.page == Page.Folders || name != s.folder) {
                            NavigationDrawerItem(
                                label = { Text(folderLabel(name)) },
                                selected = name == s.folder,
                                badge = { if (s.page == Page.Folders) FolderEditor(s, name) },
                                icon = { Icon(Icons.Default.Folder, null) },
                                modifier = Modifier.padding(horizontal = 12.dp),
                                onClick = {
                                    if (s.page == Page.Move) s.moveTo(name) else s.chooseFolder(name)
                                }
                            )
                        }
                    }
                    item {
                        if (s.page == Page.Folders) TextButton({ confirm = true }, Modifier.padding(12.dp)) {
                            Text("Aktives Konto entfernen", color = MaterialTheme.colorScheme.error)
                        } else if (!s.busy && s.folders.none { it != s.folder }) {
                            Text("Kein Zielordner verfügbar.", Modifier.padding(20.dp))
                        }
                    }
                }
                Page.Inbox -> {
                    LaunchedEffect(s, a, s.folder, s.busy) { s.completeFolder() }
                    LaunchedEffect(focusSearch) {
                        if (focusSearch) {
                            search.requestFocus()
                            focusSearch = false
                        }
                    }
                    OutlinedTextField(s.query, { s.query = it }, Modifier.fillMaxWidth().padding(12.dp)
                        .focusRequester(search).onFocusChanged { typing = it.isFocused },
                        shape = CircleShape, singleLine = true,
                        placeholder = { Text("Absender oder Betreff") },
                        leadingIcon = { Action(Icons.Default.Search, "Schnellzugriff", !s.busy) { panel = MailDialog.Commands } },
                        trailingIcon = { if (s.query.isNotEmpty()) Action(Icons.Default.Close, "Suche löschen") { s.query = "" } })
                    if (s.query.isNotBlank()) TextButton({ s.searchServer() }, enabled = !s.busy) {
                        Text("Server durchsuchen · auch Empfänger und Text")
                    }
                    if (s.serverQuery.isNotEmpty()) TextButton({ s.refresh() }, enabled = !s.busy) {
                        Text("Suche „${s.serverQuery}“ beenden")
                    }
                    InboxList(s, ordered, listState, selection)
                }
                Page.Reader -> if (letter != null) {
                    Column(Modifier.pointerInput(letter.uid, ordered) {
                        var distance = 0f
                        detectHorizontalDragGestures(onDragStart = { distance = 0f }, onDragEnd = {
                            if (!s.busy && kotlin.math.abs(distance) > 85.dp.toPx()) {
                                val index = ordered.indexOfFirst { it.uid == letter.uid }
                                if (index >= 0) ordered.getOrNull(index + if (distance < 0) 1 else -1)?.let(s::open)
                            }
                        }) { _, delta -> distance += delta }
                    }.verticalScroll(key(letter.uid) { rememberScrollState() }).padding(20.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp)) {
                        Text(letter.subject.ifBlank { "(Kein Betreff)" }, style = MaterialTheme.typography.headlineSmall)
                        Text(letter.from, color = MaterialTheme.colorScheme.primary)
                        Text(DateFormat.getDateTimeInstance().format(Date(letter.date)), style = MaterialTheme.typography.labelMedium)
                        s.parsed?.let { current ->
                            MailCalendarCard(s, a, current, letter, files.access)
                            AddCorrespondent(current, !s.busy && !s.sending && !s.moving) { person ->
                                if (s.account == a && s.page == Page.Reader && s.parsed === current) {
                                    proposedContact = person
                                    collection = DavKind.Contact
                                    dav = true
                                }
                            }
                        }
                        ReaderNavigation(s, a, letter, ordered)
                        ReaderTools(s, letter, confirmDelete) { confirmDelete = it }
                        SnoozeControls(a, s.folder, letter, !s.busy) { s.navigate(Page.Inbox); s.refresh() }
                        Row {
                            Button({ s.write(letter) }, enabled = !s.busy) { Text("Antworten") }
                            TextButton({ s.write(letter, replyAll = true) }, enabled = !s.busy) { Text("Allen antworten") }
                        }
                        Row {
                            TextButton({ s.write(letter, forward = true) }, enabled = !s.busy) { Text("Weiterleiten") }
                            if (s.attachments == null) TextButton({ s.showAttachments() }, enabled = !s.busy) {
                                Text("Anhänge anzeigen")
                            }
                        }
                        s.attachments?.let { files ->
                            if (files.isEmpty()) Text("Keine Anhänge")
                            files.forEach { file ->
                                ReaderAttachmentPreview(s.parsed?.files?.getOrNull(file.index))
                                OutlinedButton({ s.chooseDownload(file) }, enabled = !s.busy && s.saveFile != null) {
                                    Icon(Icons.Default.Download, "Speichern")
                                    Text(file.name, Modifier.padding(start = 8.dp))
                                }
                            }
                        }
                        HorizontalDivider()
                        val message = s.parsed
                        if (message != null) {
                            if (s.content.contains("S/MIME", true) && Smime.protectedBody(s.content)) {
                                SmimeReader(a, s.content, message.from)
                            } else {
                                PgpReader(a, s.content, message.from)
                                RichReader(message.html, s.content, message.headers, message.files, message.inlineIds)
                            }
                        }
                    }
                }
                Page.Write -> Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    if (!s.uncertain && !s.cms) {
                        Row(Modifier.toggleable(s.delaySend, enabled = !s.sending, role = Role.Checkbox,
                            onValueChange = { s.delaySend = it }).defaultMinSize(minHeight = 48.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(s.delaySend, null, enabled = !s.sending)
                            Spacer(Modifier.width(12.dp))
                            Text("Versand 30 Sekunden zurückhalten")
                        }
                    }
                    if (s.uncertain) {
                        Text("Versandstatus unklar. Prüfe „Gesendet“ und den Empfänger, bevor du erneut sendest.",
                            color = MaterialTheme.colorScheme.error)
                        TextButton({ s.finishDraft(delete = false) }, enabled = !s.sending) {
                            Text("Zum Postfach")
                        }
                        OutlinedButton({ s.finishDraft(delete = false, reconcile = true) }, enabled = !s.sending) {
                            Text("Geprüft – nicht zugestellt")
                        }
                        TextButton({ s.finishDraft(delete = true) }, enabled = !s.sending) {
                            Text("Als gesendet abschließen")
                        }
                    }
                    SenderControls(s, a)
                    ContactSuggestions(a, s)
                    if (!s.armored) SignatureEditor(s)
                    OutlinedTextField(s.subject, { s.subject = it; s.autosave() }, Modifier.fillMaxWidth(), enabled = !s.sending && !s.uncertain,
                        label = { Text("Betreff") }, singleLine = true)
                    TextButton({ s.pickFile?.invoke() },
                        enabled = !s.armored && s.pickFile != null && !s.busy && !s.sending && !s.uncertain && s.uploads.size < 8) {
                        Icon(Icons.Default.AttachFile, null)
                        Text("Datei anhängen · max. 1 MiB gesamt")
                    }
                    s.uploads.forEachIndexed { index, file ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(file.name, Modifier.weight(1f))
                            Action(Icons.Default.Close, "Anhang entfernen", !s.sending && !s.uncertain) {
                                s.uploads = s.uploads.filterIndexed { i, _ -> i != index }
                                s.autosave()
                            }
                        }
                    }
                    if ((s.sender.isBlank() || s.sender == a.email) && !s.armored && s.uploads.isEmpty() && s.cc.isBlank() && s.bcc.isBlank() && validRecipient(s.to.trim())) {
                        SmimeCompose(a, s.body, !s.sending && !s.busy && !s.uncertain, s.to.trim()) {
                            s.body = it
                            s.richText = false
                            s.autosave()
                        }
                        PgpCompose(a, s.body, !s.sending && !s.busy && !s.uncertain, s.to.trim()) {
                            s.body = it
                            s.richText = false
                            s.autosave()
                        }
                    }
                    if (s.armored) {
                        Text(if (s.cms) "S/MIME · Sofortversand ohne Zeitverzögerung" else "OpenPGP · Geschützter Text")
                        TextButton({ s.body = ""; s.autosave() }, enabled = !s.uncertain && !s.sending) {
                            Text("Geschützten Text entfernen")
                        }
                    } else RichBody(s)
                }
                Page.Setup -> Unit
            }
        }
    }
}

private fun folderLabel(name: String) = if (name.equals("INBOX", true)) "Posteingang" else name

@Composable
private fun Star(letter: Letter, s: UiSession) {
    Action(if (letter.starred) Icons.Default.Star else Icons.Default.StarBorder,
        if (letter.starred) "Markierung entfernen" else "Markieren", !s.busy) { s.star(letter) }
}

@Composable
internal fun DocumentPickers(session: UiSession, unlocked: Boolean) {
    val open = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (session.page == Page.Write) session.pendingUri = uri
    }
    val create = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/octet-stream")) { uri ->
        if (session.page == Page.Reader) session.pendingUri = uri
    }
    DisposableEffect(session) {
        session.pickFile = {
            try {
                open.launch(arrayOf("*/*"))
            } catch (_: Exception) {
                session.feedback = "Dateiauswahl nicht verfügbar."
            }
        }
        session.saveFile = { name ->
            try {
                create.launch(name)
            } catch (_: Exception) {
                session.feedback = "Speicherort nicht verfügbar."
            }
        }
        onDispose {
            session.pickFile = null
            session.saveFile = null
        }
    }
    LaunchedEffect(unlocked, session.pendingUri) {
        if (unlocked) session.pendingUri?.let(session::processDocument)
    }
}

@Composable
internal fun AddressField(label: String, value: String, enabled: Boolean, contacts: List<String>, change: (String) -> Unit) {
    OutlinedTextField(value, change, Modifier.fillMaxWidth(), enabled = enabled,
        label = { Text(label) }, singleLine = true,
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
        isError = value.isNotBlank() && recipients(value, "", "") == null)
    val boundary = maxOf(value.lastIndexOf(','), value.lastIndexOf(';')) + 1
    val prefix = value.substring(boundary).trim()
    if (enabled && prefix.length >= 2) {
        contacts.asSequence().filter { it.contains(prefix, true) && !it.equals(prefix, true) }.take(4).toList().forEach { email ->
            TextButton({ change(value.take(boundary) + (if (boundary > 0) " " else "") + email) }) { Text(email) }
        }
    }
}

@Composable
private fun SignatureEditor(s: UiSession) {
    var editing by remember { mutableStateOf(false) }
    TextButton({ editing = true }, enabled = !s.sending && !s.uncertain && !s.busy) {
        Text("Kontosignatur bearbeiten")
    }
    if (editing) {
        var text by remember { mutableStateOf(s.signature) }
        AlertDialog(
            onDismissRequest = { editing = false },
            title = { Text("Signatur für neue Nachrichten") },
            text = {
                OutlinedTextField(text, { text = it }, label = { Text("Signatur") },
                    minLines = 3, maxLines = 8, isError = text.length > 8192)
            },
            confirmButton = {
                TextButton({ editing = false; s.updateSignature(text) }, enabled = text.length <= 8192) {
                    Text("Speichern")
                }
            },
            dismissButton = { TextButton({ editing = false }) { Text("Abbrechen") } }
        )
    }
}
