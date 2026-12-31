package org.schwier.leoposta

import java.time.DateTimeException
import java.time.LocalDateTime
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

internal const val taskReminderKey = "TASK-REMINDER"
internal const val taskParentKey = "TASK-PARENT"

internal class TaskUpdate(val wire: String, val advanced: Boolean)

private val singleTaskFields = setOf("UID", "DTSTART", "DUE", "DURATION", "STATUS", "RRULE", "COMPLETED",
    "PERCENT-COMPLETE", "SEQUENCE", "DTSTAMP", "LAST-MODIFIED", "CREATED", "SUMMARY", "DESCRIPTION")
private val stampFormat = DateTimeFormatter.ofPattern("uuuuMMdd'T'HHmmss'Z'")
private val remainingCount = Regex("""(?i)(^|;)COUNT=[0-9]+(?=;|$)""")

internal fun taskFormValues(doc: DavDocument?, defaults: Map<String, String>): Map<String, String> = buildMap {
    DavKind.Task.fields.keys.filterNot { it == "STATUS" }.forEach { name ->
        put(name, doc?.field(name) ?: defaults[name].orEmpty())
    }
    if (doc == null) defaults[taskParentKey]?.let { put(taskParentKey, it) }
}

internal fun taskDone(doc: DavDocument): Boolean =
    doc.field("STATUS").trim().uppercase() in setOf("COMPLETED", "CANCELLED") || doc.properties("COMPLETED").any()

private fun parentLine(value: String, uid: String): String {
    require(value.length in 1..1024 && value.isNotBlank() && value.none(Char::isISOControl) && value != uid)
    val escaped = value.replace("\\", "\\\\").replace(",", "\\,").replace(";", "\\;")
    return "RELATED-TO;RELTYPE=PARENT:$escaped"
}

private fun DavDocument.requireTask() {
    require(kind == DavKind.Task && writable && components.size == 1 && field("UID").isNotBlank())
    require(singleTaskFields.none { properties(it).take(2).count() > 1 })
}

private fun nextSequence(doc: DavDocument): Int {
    val sequence = doc.property("SEQUENCE")
    if (sequence.isEmpty()) return 1
    val value = sequence.substringAfter(':', "")
    require(value.length in 1..10 && value.all { it in '0'..'9' })
    val number = requireNotNull(value.toIntOrNull())
    require(number < Int.MAX_VALUE)
    return number + 1
}

private class TaskLines(val doc: DavDocument) {
    val out = doc.lines.toMutableList()
    private val additions = mutableListOf<String>()

    fun set(name: String, value: String?) {
        val index = doc.position(name)
        if (index == null) {
            if (value != null) additions.add("$name:$value")
        } else {
            val end = contactSeparator(doc.lines[index])
            require(end > 0)
            out[index] = if (value == null) "" else doc.lines[index].take(end + 1) + value
        }
    }

    fun anchor(due: String) {
        require(key(due) == "DUE" && ':' in due)
        additions.add("DTSTART" + due.drop(3))
    }

    fun finish(alarm: List<String>, parent: String?): DavDocument {
        if (parent != null) additions.add(parentLine(parent, doc.field("UID")))
        val end = doc.master.last
        val before = doc.master.firstOrNull { doc.lines[it].equals("BEGIN:VALARM", true) } ?: end
        out.addAll(end, alarm)
        out.addAll(before, additions)
        return DavDocument(fileWire(out.filter(String::isNotBlank)), DavKind.Task)
    }
}

private fun taskUpdate(original: DavDocument?, changes: Map<String, String>): TaskUpdate {
    val doc = original ?: emptyDav(DavKind.Task)
    doc.requireTask()
    require(changes.keys.all { it in DavKind.Task.fields || it == taskReminderKey || it == taskParentKey })
    val parent = changes[taskParentKey]
    require(parent == null || original == null)
    val regular = changes.filterKeys { it in DavKind.Task.fields }.toMutableMap()
    if (original == null && regular["STATUS"].isNullOrEmpty()) regular["STATUS"] = "NEEDS-ACTION"
    val status = regular["STATUS"]?.takeIf { it != doc.field("STATUS") || it == "NEEDS-ACTION" && taskDone(doc) }
    require(status == null || status in setOf("NEEDS-ACTION", "COMPLETED", "CANCELLED", "IN-PROCESS"))
    val completing = status == "COMPLETED" && !taskDone(doc)
    val dueChanged = regular["DUE"]?.let { it != doc.field("DUE") } == true
    val ruleChanged = regular["RRULE"]?.let { it != doc.field("RRULE") } == true
    val recurring = doc.property("RRULE").isNotEmpty()
    val unsupported = doc.properties("RDATE").any() || doc.properties("EXRULE").any()
    if (completing || ruleChanged || dueChanged) require(!unsupported)
    if (ruleChanged || dueChanged) require(doc.properties("EXDATE").none())
    if (completing && (recurring || !regular["RRULE"].isNullOrEmpty())) require(!dueChanged && !ruleChanged)
    val advance = if (completing && recurring) nextTaskDate(doc) else null
    if (advance != null) regular["STATUS"] = "NEEDS-ACTION"
    val edited = DavDocument(doc.render(regular, ContactPhotoEdit.Keep), DavKind.Task)
    val result = TaskLines(edited)
    val stamp = LocalDateTime.now(ZoneOffset.UTC).format(stampFormat)
    result.set("DTSTAMP", stamp)
    result.set("LAST-MODIFIED", stamp)
    result.set("SEQUENCE", nextSequence(doc).toString())
    if (original == null) result.set("CREATED", stamp)
    if (status != null) {
        val done = status == "COMPLETED" && advance == null
        result.set("COMPLETED", if (done) stamp else null)
        result.set("PERCENT-COMPLETE", if (done) "100" else null)
    }
    val start = edited.property("DTSTART")
    val due = edited.property("DUE")
    val repeated = edited.property("RRULE").isNotEmpty()
    if (advance != null) {
        if (start.isNotEmpty()) result.set("DTSTART", advance.start)
        else result.anchor(due.substringBefore(':') + ":" + advance.start)
        if (advance.due != null) result.set("DUE", advance.due)
        if (advance.remaining != null) {
            val rule = doc.property("RRULE").substringAfter(':')
            require(remainingCount.containsMatchIn(rule))
            result.set("RRULE", remainingCount.replace(rule) { it.groupValues[1] + "COUNT=" + advance.remaining })
        }
    } else if (repeated && (dueChanged || ruleChanged)) {
        if (start.isEmpty()) result.anchor(due)
        else if (dueChanged && recurring && doc.property("DUE").isNotEmpty()) {
            require(due.isNotEmpty())
            result.set("DTSTART", shiftedTaskStart(doc, due))
        }
    }
    val alarms = TaskAlarms(edited)
    if (ruleChanged && !repeated && recurring && start.isNotEmpty() && doc.field("DTSTART") == doc.field("DUE")) {
        val params = start.substringBefore(':').split(';').drop(1)
        require(params.all { it.uppercase() in setOf("VALUE=DATE", "VALUE=DATE-TIME") || it.startsWith("TZID=", true) })
        require(alarms.independentOfStart())
        require(start.drop(7) == doc.property("DUE").drop(3))
        result.set("DTSTART", null)
    }
    val alarm = alarms.apply(result.out, changes[taskReminderKey],
        advance?.let { taskTriggerShift(doc, it) }, due.isNotEmpty() || edited.property("DURATION").isNotEmpty())
    val saved = result.finish(alarm, parent)
    saved.requireTask()
    if (dueChanged || ruleChanged || completing || changes[taskReminderKey] != null) {
        validateTaskSchedule(saved)
        if (repeated && (ruleChanged || dueChanged)) nextTaskDate(saved)
    }
    return TaskUpdate(saved.raw, advance != null)
}

internal fun renderTask(original: DavDocument?, changes: Map<String, String>): TaskUpdate = try {
    taskUpdate(original, changes)
} catch (_: DateTimeException) {
    throw IllegalArgumentException()
} catch (_: ArithmeticException) {
    throw IllegalArgumentException()
}
