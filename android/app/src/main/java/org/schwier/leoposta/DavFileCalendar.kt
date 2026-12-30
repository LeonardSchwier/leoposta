package org.schwier.leoposta

private const val HEADER = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//leoposta//EN\r\n"
private const val FOOTER = "END:VCALENDAR\r\n"

internal fun calendarEntries(calendar: FileBlock) = calendar.children.filter { it.type != "VTIMEZONE" }
    .also { require(it.isNotEmpty()) }

private fun registerZones(calendar: FileBlock, zones: MutableMap<String, FileBlock>) {
    for (zone in calendar.children.filter { it.type == "VTIMEZONE" }) {
        val id = requireNotNull(zone.one("TZID"))
        require(id.isNotBlank() && id.length <= 1024)
        val old = zones.putIfAbsent(id, zone)
        require(old == null || old.wire == zone.wire) { "Widersprüchliche Zeitzonen" }
    }
}

internal fun mergeCalendarFiles(calendars: List<FileBlock>): String {
    val zones = linkedMapOf<String, FileBlock>()
    val entries = mutableListOf<FileBlock>()
    val metadata = linkedMapOf<String, List<String>>()
    for (calendar in calendars) {
        registerZones(calendar, zones)
        for ((key, fields) in calendar.properties.groupBy { it.name }) {
            if (key == "PRODID" || key == "VERSION") continue
            val lines = fields.map { it.raw }
            val old = metadata.putIfAbsent(key, lines)
            require(old == null || old == lines)
        }
        entries.addAll(calendarEntries(calendar))
    }
    return buildString {
        append(HEADER)
        metadata.values.flatten().forEach { append(fold(it), "\r\n") }
        zones.values.forEach { append(it.wire) }
        entries.forEach { append(it.wire) }
        append(FOOTER)
    }
}

private fun FileBlock.unsafeForImport(): Boolean {
    if (properties.any { it.name == "ORGANIZER" || it.name == "ATTENDEE" || it.name == "METHOD" }) return true
    if (type == "VALARM" && !one("ACTION").equals("DISPLAY", true)) return true
    return children.any { it.unsafeForImport() }
}

private class EventSeries {
    val occurrences = linkedMapOf<String, String>()
    val zoneIds = linkedSetOf<String>()
    var unsafe = false

    fun include(event: FileBlock, generated: Boolean, id: String, batch: FileBatchBuilder) {
        val recurrence = event.one("RECURRENCE-ID")
        require(recurrence == null || recurrence.isNotBlank())
        if (event.unsafeForImport() || event.one("DTSTART").isNullOrBlank()) unsafe = true
        val text = if (generated) {
            event.wire.replaceFirst("BEGIN:VEVENT\r\n", "BEGIN:VEVENT\r\nUID:$id\r\n")
        } else event.wire
        val previous = occurrences[recurrence.orEmpty()]
        if (previous != null) {
            require(previous == text) { "Widersprüchliche Angaben zu einem Serientermin" }
            batch.duplicates++
            return
        }
        event.properties.mapNotNullTo(zoneIds) { it.zone }
        occurrences[recurrence.orEmpty()] = text
    }
}

internal fun importEvents(calendar: FileBlock, batch: FileBatchBuilder) {
    val zones = linkedMapOf<String, FileBlock>()
    registerZones(calendar, zones)
    val zoneBytes = zones.mapValues { it.value.wire.toByteArray().size }
    var remaining = DavFileCodec.MAX_BYTES
    val groups = linkedMapOf<String, EventSeries>()
    for (entry in calendarEntries(calendar)) {
        if (entry.type != "VEVENT") {
            batch.reject("Nur Termine können importiert werden")
            continue
        }
        val original = entry.uid()
        val id = original ?: entry.stableId()
        groups.getOrPut(id) { EventSeries() }.include(entry, original == null, id, batch)
    }
    for ((id, series) in groups) {
        if (series.unsafe) {
            batch.reject("Termin ohne Beginn, mit Einladung oder ungeeignetem Alarm")
            continue
        }
        val text = buildString {
            append(HEADER)
            for (name in series.zoneIds) {
                val zone = zones[name] ?: continue
                remaining -= zoneBytes.getValue(name)
                require(remaining >= 0)
                append(zone.wire)
            }
            series.occurrences.values.forEach { append(it) }
            append(FOOTER)
        }
        batch.add(id, text)
    }
}
