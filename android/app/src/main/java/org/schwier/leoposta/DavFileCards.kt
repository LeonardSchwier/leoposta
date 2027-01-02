package org.schwier.leoposta

private const val CARD_LIMIT = 64 * 1024

private fun FileBlock.supportedVersion() = fields("VERSION").singleOrNull()?.value in setOf("3.0", "4.0")

internal fun existingCardId(card: FileBlock): String {
    require(card.supportedVersion() && card.wire.toByteArray().size <= CARD_LIMIT)
    return requireNotNull(card.uid())
}

private fun FileBlock.displayName(id: String): String {
    val name = properties.firstOrNull { it.name == "N" }?.value.orEmpty()
    val parts = mutableListOf<String>()
    var escaped = false
    var start = 0
    for (i in name.indices) {
        if (!escaped && name[i] == ';') {
            parts.add(name.substring(start, i).trim())
            start = i + 1
        }
        escaped = !escaped && name[i] == '\\'
    }
    parts.add(name.substring(start).trim())
    val formatted = listOf(3, 1, 2, 0, 4).mapNotNull { parts.getOrNull(it) }
        .filter { it.isNotBlank() }.joinToString(" ")
    if (formatted.isNotEmpty()) return formatted
    val fallback = listOf("EMAIL", "ORG", "TEL").firstNotNullOfOrNull { field ->
        properties.firstOrNull { it.name == field && it.value.isNotBlank() }?.value
    } ?: id
    return fallback.replace("\\", "\\\\").replace(",", "\\,").replace(";", "\\;")
}

internal fun importCards(cards: List<FileBlock>, batch: FileBatchBuilder) {
    for (card in cards) {
        if (!card.supportedVersion()) {
            batch.reject("vCard-Version fehlt oder wird nicht unterstützt")
            continue
        }
        if (card.wire.toByteArray().size > CARD_LIMIT) {
            batch.reject("Kontakt größer als 64 KiB")
            continue
        }
        val original = try {
            card.uid()
        } catch (_: IllegalArgumentException) {
            batch.reject("Ungültige Kontaktkennung")
            continue
        }
        val id = original ?: card.stableId()
        val lines = card.properties.map { it.raw }.toMutableList()
        if (original == null) lines.add("UID:urn:uuid:$id")
        if (card.fields("FN").none { it.value.isNotBlank() }) {
            lines.removeAll { key(it) == "FN" }
            lines.add("FN:" + card.displayName(id))
        }
        val text = contactForUpload(fileWire(listOf("BEGIN:VCARD") + lines + "END:VCARD"))
        if (text.toByteArray().size > CARD_LIMIT) batch.reject("Kontakt größer als 64 KiB")
        else batch.add(id, text)
    }
}
