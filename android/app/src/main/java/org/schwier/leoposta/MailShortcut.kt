package org.schwier.leoposta

import org.schwier.leoposta.MailShortcut.*

internal enum class MailShortcut {
    Palette, Menu, Preferences, Shortcuts, Search, Escape, Compose, Next, Previous,
    ExtendDown, ExtendUp, Reply, Archive, Delete, Star, Read, Move, Send
}

internal val mailShortcutHelp: List<Pair<String, String>> = listOf(
    "Schnellzugriff" to "Ctrl+K",
    "Konten und Ordner" to "F10",
    "Einstellungen" to "Ctrl+,",
    "Tastenkürzel" to "? / Ctrl+?",
    "Suche" to "/",
    "Zurück oder Auswahl aufheben" to "Esc",
    "Schreiben" to "N / C / Ctrl+N",
    "Nächste Nachricht" to "J / ↓",
    "Vorherige Nachricht" to "K / ↑",
    "Auswahl erweitern" to "Shift+↓ / Shift+↑",
    "Antworten" to "R",
    "Archivieren" to "A",
    "Löschen bestätigen" to "D / Delete",
    "Markierung ändern" to "S",
    "Lesestatus ändern" to "U",
    "Verschieben" to "V",
    "Senden" to "Ctrl+Enter"
)

internal fun mailShortcut(
    key: String,
    command: Boolean = false,
    shift: Boolean = false,
    alt: Boolean = false,
    repeat: Boolean = false,
    typing: Boolean = false,
    editor: Boolean = false
): MailShortcut? {
    if (alt || repeat) return null
    if (key == "Esc" && !command && !shift) return Escape
    if (editor) return if (command && !shift && key == "Enter") Send else null
    if (command) {
        if (shift && key != "?") return null
        return when (key) {
            "K" -> Palette
            "," -> Preferences
            "?" -> Shortcuts
            "N" -> Compose
            else -> null
        }
    }
    if (typing) return null
    if (shift) return when (key) {
        "↓" -> ExtendDown
        "↑" -> ExtendUp
        "?" -> Shortcuts
        "/" -> Search
        else -> null
    }
    return when (key) {
        "F10" -> Menu
        "?" -> Shortcuts
        "/" -> Search
        "N", "C" -> Compose
        "J", "↓" -> Next
        "K", "↑" -> Previous
        "R" -> Reply
        "A" -> Archive
        "D", "Delete" -> Delete
        "S" -> Star
        "U" -> Read
        "V" -> Move
        else -> null
    }
}
