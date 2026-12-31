package org.schwier.leoposta

internal class TaskWriteResult(val advanced: Boolean, val deleted: Boolean, val steps: StepResult) {
    fun notice(): String {
        val headline = when {
            deleted -> "Aufgabe gelöscht"
            advanced -> "Nächste Fälligkeit gespeichert"
            else -> "Aufgabe gespeichert"
        }
        if (steps.failed == 1) return "$headline. 1 Schritt nicht bestätigt. Bitte prüfen."
        if (steps.failed > 1) return "$headline. ${steps.failed} Schritte nicht bestätigt. Bitte prüfen."
        return when (steps.changed) {
            0 -> headline
            1 -> "$headline · 1 Schritt aktualisiert"
            else -> "$headline · ${steps.changed} Schritte aktualisiert"
        }
    }
}

internal fun writeTask(
    list: TaskSteps, original: DavResource?, fields: Map<String, String>?,
    checkActive: () -> Unit, submit: (DavResource?, TaskUpdate?) -> Unit
): TaskWriteResult {
    checkActive()
    require(original != null || fields != null)
    if (original != null) require(list.contains(original) && original.document.writable)
    fields?.get(taskParentKey)?.let { require(original == null && list.hasRoot(it)) }
    val update = fields?.let { renderTask(original?.document, it) }
    val action = when {
        update == null -> StepAction.Delete
        update.advanced -> StepAction.Advance
        else -> null
    }
    val writeParent = {
        checkActive()
        submit(original, update)
    }
    val result = if (action == null) {
        writeParent()
        StepResult(0, 0)
    } else {
        list.change(requireNotNull(original), action, writeParent) { child ->
            checkActive()
            val next = if (action == StepAction.Delete) null else
                renderTask(child.document, mapOf("STATUS" to "NEEDS-ACTION"))
            checkActive()
            submit(child, next)
        }
    }
    return TaskWriteResult(action == StepAction.Advance, action == StepAction.Delete, result)
}
