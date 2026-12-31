package org.schwier.leoposta

import java.text.NumberFormat
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale

internal class MailCopyChoice private constructor(
    val selection: MailCopyScope,
    val names: List<String>,
    val omitted: Boolean
) {
    constructor(folders: List<String>, saved: MailCopyIndex?) : this(
        saved?.scope ?: MailCopyScope(3, emptyList()),
        buildSet {
            add("INBOX")
            saved?.let { addAll(it.scope.folders) }
            folders.filterTo(this) { validMailCopyPath(it) && !it.equals("INBOX", true) }
        }.toList(),
        folders.any { !validMailCopyPath(it) }
    )

    fun canToggle(name: String): Boolean = name != "INBOX" && name in names &&
        (name in selection.folders || selection.folders.size < 100)

    fun toggled(name: String): MailCopyChoice {
        require(canToggle(name))
        val current = selection.folders
        val folders = if (name in current) current - name else current + name
        return MailCopyChoice(MailCopyScope(selection.months, folders), names, omitted)
    }

    fun months(n: Int) = MailCopyChoice(MailCopyScope(n, selection.folders), names, omitted)

    fun summary(today: LocalDate): String {
        val date = selection.since(today)?.format(DateTimeFormatter.ofPattern("dd.MM.yyyy", Locale.GERMANY))
        val interval = if (date == null) "Alle Nachrichten" else "Ab $date"
        return "$interval · ${selection.folders.size} Ordner"
    }
}

internal class MailCopySummary(folders: List<MailCopyFolder>) {
    val listed = folders.sumOf { it.listed }
    val available = folders.sumOf { it.available }
    val missing = listed - available
    val bytes = folders.sumOf { it.bytes }
    val truncated = folders.any { it.truncated }
    private val format = NumberFormat.getIntegerInstance(Locale.GERMANY)
    private val noun = if (listed == 1) "Nachricht" else "Nachrichten"
    val counts = "${format.format(available)} von ${format.format(listed)} $noun offline"
    val storage = "${format.format(bytes)} Byte verschlüsselt"
}
