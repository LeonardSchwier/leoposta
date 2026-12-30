package org.schwier.leoposta

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable
fun ReaderHeaderSummary(headers: String) {
    val lines = remember(headers) { readerHeaderSummary(headers) }
    val hops = remember(headers) { readerRoute(headers) }
    var route by remember(headers) { mutableStateOf(false) }
    var details by remember(headers) { mutableStateOf(false) }
    for (line in lines) {
        if (line.startsWith("Warnung")) {
            Text(line, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium,
                modifier = Modifier.semantics { liveRegion = LiveRegionMode.Polite })
        } else if (line.startsWith("Von:") || details) {
            Text(line, style = MaterialTheme.typography.bodySmall)
        }
    }
    if (hops.isNotEmpty()) {
        TextButton({ route = !route }) { Text(if (route) "Transportweg ausblenden" else "Transportweg · ${hops.size} Stationen") }
        if (route) {
            Text("Vom Absender zum Postfach · Angaben aus dem Nachrichtenkopf, ungeprüft.",
                style = MaterialTheme.typography.bodySmall)
            for ((i, hop) in hops.withIndex()) SelectionContainer {
                Text("${i + 1}. $hop", style = MaterialTheme.typography.bodySmall)
            }
        }
    }
    if (lines.any { !it.startsWith("Von:") && !it.startsWith("Warnung") }) {
        TextButton(onClick = { details = !details }) { Text(if (details) "Weniger" else "Nachrichtendetails") }
    }
}

@Composable
fun RichReader(html: String, plain: String, headers: String,
               files: List<Upload> = emptyList(), inlineIds: Map<String, Int> = emptyMap()) {
    val context = LocalContext.current
    var showLinks by remember(html, plain) { mutableStateOf(false) }
    var usePlain by remember(html, plain) { mutableStateOf(false) }
    var pending by remember(html, plain) { mutableStateOf<ReaderLink?>(null) }
    var failed by remember(html, plain) { mutableStateOf(false) }
    val content by produceState<ReaderContent?>(null, html, plain, usePlain) {
        value = null
        value = withContext(Dispatchers.Default) { readerContent(if (usePlain) "" else html, plain) }
    }
    val inline by produceState<List<Int>>(emptyList(), html, inlineIds, usePlain) {
        value = emptyList()
        if (!usePlain && inlineIds.isNotEmpty()) {
            value = withContext(Dispatchers.Default) { readerInline(html, inlineIds) }
        }
    }
    Column(Modifier.fillMaxWidth()) {
        ReaderHeaderSummary(headers)
        Text("Externe Bilder und Tracking sind blockiert. Links können beim Öffnen Daten übertragen.",
            style = MaterialTheme.typography.bodySmall)
        if (html.isNotBlank() && plain.isNotBlank()) {
            TextButton(onClick = { usePlain = !usePlain }) { Text(if (usePlain) "Formatiert anzeigen" else "Nur Text") }
        }
        val model = content
        if (model == null) {
            LinearProgressIndicator(Modifier.fillMaxWidth())
        } else {
            if (model.limited) Text("Darstellungsgrenze erreicht. Textvorschau ist möglicherweise unvollständig.")
            if (model.blocked && model.runs.all { it.text.isBlank() }) Text("Kein sichtbarer Text.")
            if (failed) Text("Link konnte nicht geöffnet werden.", color = MaterialTheme.colorScheme.error)
            val links = remember(model) { model.runs.mapNotNull { it.link }.distinctBy { it.url } }
            if (links.isNotEmpty()) {
                TextButton({ showLinks = !showLinks }, modifier = Modifier.semantics {
                    stateDescription = if (showLinks) "Geöffnet" else "Geschlossen"
                }) { Text(if (showLinks) "Linkziele ausblenden" else "Linkziele prüfen · ${links.size}") }
                if (showLinks) for (link in links) {
                    OutlinedButton({ pending = link }, Modifier.fillMaxWidth()) {
                        Column(Modifier.fillMaxWidth()) {
                            Text(link.host, style = MaterialTheme.typography.titleSmall)
                            Text(link.url, maxLines = 2, overflow = TextOverflow.Ellipsis,
                                style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
            val color = MaterialTheme.colorScheme.primary
            val quoteColor = MaterialTheme.colorScheme.onSurfaceVariant
            val text = remember(model, color, quoteColor) {
                buildAnnotatedString {
                    for (run in model.runs) {
                        val start = length
                        append(run.text)
                        addStyle(SpanStyle(
                            fontWeight = if (run.bold) FontWeight.Bold else null,
                            fontStyle = if (run.italic || run.quote) FontStyle.Italic else null,
                            fontFamily = if (run.mono) FontFamily.Monospace else null,
                            textDecoration = if (run.underline) TextDecoration.Underline else null,
                            color = if (run.quote) quoteColor else androidx.compose.ui.graphics.Color.Unspecified
                        ), start, length)
                        run.link?.let { destination ->
                            val styles = TextLinkStyles(style = SpanStyle(color = color, textDecoration = TextDecoration.Underline))
                            addLink(LinkAnnotation.Clickable(destination.host, styles) { pending = destination }, start, length)
                        }
                    }
                }
            }
            SelectionContainer { Text(text, style = MaterialTheme.typography.bodyLarge) }
            if (!usePlain && inline.isNotEmpty()) {
                Text("Eingebettete Bilder", Modifier.padding(top = 12.dp).semantics { heading() },
                    style = MaterialTheme.typography.titleSmall)
                for (index in inline) {
                    val file = files.getOrNull(index) ?: continue
                    if (readerFormat(file.bytes) == ReaderFormat.Image) ReaderAttachmentPreview(file)
                }
            }
        }
    }

    pending?.let { target ->
        AlertDialog(
            onDismissRequest = { pending = null },
            title = { Text("Externe Seite öffnen?") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    Text("Ziel aus der Nachricht · keine Netzwerkabfrage", style = MaterialTheme.typography.labelMedium)
                    Text(target.host, Modifier.semantics { heading() }, style = MaterialTheme.typography.titleMedium)
                    if (target.host.split('.').any { it.startsWith("xn--") }) {
                        Text("Internationalisierter Domainname. Schreibweise sorgfältig prüfen.",
                            color = MaterialTheme.colorScheme.error)
                    }
                    Text("Der Anbieter kann Ihre IP-Adresse und die Linkkennung erhalten.")
                    SelectionContainer { Text(target.url) }
                }
            },
            confirmButton = {
                Button(onClick = {
                    pending = null
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(target.url)).addCategory(Intent.CATEGORY_BROWSABLE)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    failed = runCatching { context.startActivity(intent) }.isFailure
                }) { Text("Öffnen") }
            },
            dismissButton = { TextButton(onClick = { pending = null }) { Text("Abbrechen") } }
        )
    }
}
