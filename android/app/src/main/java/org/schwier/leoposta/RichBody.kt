package org.schwier.leoposta

import android.content.ClipboardManager
import android.text.Html
import android.text.Spanned
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.fromHtml
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
internal fun RichBody(session: UiSession) {
    val editable = !session.sending && !session.uncertain
    var value by remember { mutableStateOf(TextFieldValue(session.body)) }
    val field = if (value.text == session.body) value else TextFieldValue(session.body)
    var preview by remember { mutableStateOf(false) }
    fun update(next: TextFieldValue) {
        value = next
        if (next.text != session.body) {
            session.body = next.text
            session.autosave()
        }
    }
    val context = LocalContext.current
    var notice by remember { mutableStateOf("") }
    var paste by remember { mutableStateOf<RichPaste?>(null) }
    var linking by remember { mutableStateOf(false) }
    var destination by remember { mutableStateOf("") }
    fun insert(text: String, start: Int = field.selection.min, end: Int = field.selection.max) {
        val result = field.text.replaceRange(start, end, text)
        update(TextFieldValue(result, TextRange(start + text.length)))
    }
    fun wrap(marker: String, close: String = marker) {
        val start = field.selection.min
        val end = field.selection.max
        val text = field.text
        val formatted = text.take(start) + marker + text.substring(start, end) + close + text.drop(end)
        update(TextFieldValue(formatted, TextRange(start + marker.length, end + marker.length)))
    }
    fun prefix(marker: String) {
        val start = field.text.lastIndexOf('\n', field.selection.min - 1) + 1
        val text = field.text.take(start) + marker + field.text.drop(start)
        update(TextFieldValue(text, TextRange(field.selection.min + marker.length, field.selection.max + marker.length)))
    }
    val source = session.formattedReply
    if (source != null && editable && !session.richText && source.matches(session.body)) {
        key(source) {
            val lifecycle = LocalLifecycleOwner.current.lifecycle
            val choice by produceState<FormattedReply.Choice?>(null, source) {
                this.value = withContext(Dispatchers.Default) { source.prepare() }
            }
            choice?.let { selected ->
                TextButton({
                    if (lifecycle.currentState == Lifecycle.State.RESUMED) session.useQuotation(selected)
                }, enabled = !session.busy && !session.restoring) { Text("Formatiertes Zitat verwenden") }
            }
        }
    }
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("Markdown", Modifier.weight(1f), style = MaterialTheme.typography.labelLarge)
        if (session.richText) {
            TextButton({ preview = !preview }) { Text(if (preview) "Bearbeiten" else "Vorschau") }
        }
        Switch(session.richText, {
            session.richText = it
            preview = false
            session.autosave()
        }, enabled = editable)
    }
    if (notice.isNotEmpty()) Text(notice, color = MaterialTheme.colorScheme.error)
    if (session.richText && !preview) {
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            IconButton({ wrap("**") }, enabled = editable) { Icon(Icons.Default.FormatBold, "Fett") }
            IconButton({ wrap("*") }, enabled = editable) { Icon(Icons.Default.FormatItalic, "Kursiv") }
            IconButton({ wrap("[u]", "[/u]") }, enabled = editable) { Icon(Icons.Default.FormatUnderlined, "Unterstreichen") }
            IconButton({ wrap("~~") }, enabled = editable) { Icon(Icons.Default.StrikethroughS, "Durchgestrichen") }
            IconButton({ wrap("`") }, enabled = editable) { Icon(Icons.Default.Code, "Code") }
            IconButton({ linking = true }, enabled = editable) { Icon(Icons.Default.Link, "Link einfügen") }
            FormatOptions("Schriftgröße", RichText.sizes, editable) { wrap("[size=$it]", "[/size]") }
            FormatOptions("Textfarbe", RichText.colours, editable) { wrap("[color=$it]", "[/color]") }
            IconButton({ prefix("# ") }, enabled = editable) { Icon(Icons.Default.Title, "Überschrift") }
            IconButton({ prefix("- ") }, enabled = editable) { Icon(Icons.Default.FormatListBulleted, "Liste") }
            IconButton({
                val start = if (field.selection.collapsed) 0 else field.selection.min
                val end = if (field.selection.collapsed) field.text.length else field.selection.max
                insert(RichText.literal(RichText.unformat(field.text.substring(start, end))), start, end)
            }, enabled = editable) { Icon(Icons.Default.FormatClear, "Formatierung entfernen") }
        }
        TextButton({
            notice = ""
            try {
                val clip = requireNotNull(context.getSystemService(ClipboardManager::class.java)?.primaryClip)
                val item = clip.getItemAt(0)
                val plain = item.text
                val html = item.htmlText
                require((plain?.length ?: 0) <= 128 * 1024 && (html?.length ?: 0) <= 128 * 1024)
                val rich = html ?: (plain as? Spanned)?.let { Html.toHtml(it, Html.TO_HTML_PARAGRAPH_LINES_CONSECUTIVE) }
                val source = plain?.toString() ?: rich?.let { org.jsoup.Jsoup.parseBodyFragment(it).text() }
                paste = RichPaste(requireNotNull(source), rich?.let(RichText::pasteHtml))
            } catch (_: Exception) {
                notice = "Kein geeigneter Text in der Zwischenablage. Maximal 128 KiB."
            }
        }, enabled = editable) { Text("Mit Formatierung einfügen") }
    }
    if (linking && editable) {
        var label by remember { mutableStateOf(field.text.substring(field.selection.min, field.selection.max)) }
        var url by remember { mutableStateOf("") }
        val link = RichText.link(label, url)
        AlertDialog(onDismissRequest = { linking = false },
            title = { Text("Link einfügen") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    OutlinedTextField(label, { label = it }, label = { Text("Linktext") }, singleLine = true)
                    OutlinedTextField(url, { url = it }, label = { Text("HTTPS-Adresse") }, singleLine = true)
                    if (link == null) Text("Vollständige HTTPS-Adresse ohne Zugangsdaten eingeben.")
                    else Text("Ziel prüfen: ${readerLink(url.trim())?.host}\n${url.trim()}")
                }
            },
            confirmButton = {
                TextButton({ link?.let { insert(it) }; linking = false }, enabled = link != null) { Text("Einfügen") }
            },
            dismissButton = { TextButton({ linking = false }) { Text("Abbrechen") } })
    }
    paste?.let { clip ->
        AlertDialog(onDismissRequest = { paste = null },
            title = { Text("Text einfügen") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Bilder und externe Stile werden entfernt.")
                    Text((clip.formatted ?: clip.text).take(1000), maxLines = 6, overflow = TextOverflow.Ellipsis)
                    TextButton({ insert(RichText.literal(clip.text)); paste = null }, enabled = editable) {
                        Text("Als Text einfügen")
                    }
                }
            },
            confirmButton = {
                TextButton({ insert(clip.formatted ?: clip.text); paste = null }, enabled = editable) {
                    Text(if (clip.formatted == null) "Markdown formatieren" else "Formatiert einfügen")
                }
            },
            dismissButton = { TextButton({ paste = null }) { Text("Abbrechen") } })
    }
    if (destination.isNotBlank()) {
        AlertDialog(onDismissRequest = { destination = "" }, title = { Text("Linkziel") },
            text = { Text(destination, Modifier.verticalScroll(rememberScrollState())) },
            confirmButton = { TextButton({ destination = "" }) { Text("Schließen") } })
    }
    if (preview && session.richText) {
        val text = remember(session.body) {
            AnnotatedString.fromHtml(RichText.html(session.body), linkInteractionListener = { clicked ->
                if (clicked is LinkAnnotation.Url) destination = clicked.url
            })
        }
        OutlinedCard(Modifier.fillMaxWidth()) { Text(text, Modifier.padding(16.dp)) }
    } else {
        OutlinedTextField(field, ::update, Modifier.fillMaxWidth(), enabled = editable,
            label = { Text("Nachricht") }, minLines = 10)
    }
}

private class RichPaste(val text: String, val formatted: String?)

@Composable
private fun <T> FormatOptions(label: String, choices: Map<String, T>, enabled: Boolean, choose: (T) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        TextButton({ open = true }, enabled = enabled) { Text(label) }
        DropdownMenu(open, { open = false }) {
            for ((name, value) in choices) {
                DropdownMenuItem(text = { Text(name) }, onClick = { open = false; choose(value) }, enabled = enabled)
            }
        }
    }
}
