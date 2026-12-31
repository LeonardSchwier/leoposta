package org.schwier.leoposta

import java.util.concurrent.CancellationException

internal enum class StepAction { Advance, Delete }

internal data class StepResult(val changed: Int, val failed: Int)

private enum class Relation { Parent, Child, Other, Unsafe }

private val relationParameter = Regex(""";([a-zA-Z0-9-]+)=("[^"]+"|[^";:]+)""")

private fun relationship(line: String): Relation {
    val end = contactSeparator(line)
    if (end < 0 || !line.substringBefore(';').substringBefore(':').equals("RELATED-TO", true)) return Relation.Unsafe
    var index = "RELATED-TO".length
    var type: String? = null
    while (index < end) {
        val parameter = relationParameter.matchAt(line, index) ?: return Relation.Unsafe
        val name = parameter.groupValues[1].uppercase()
        if (name == "RELTYPE") {
            if (type != null) return Relation.Unsafe
            type = parameter.groupValues[2].removeSurrounding("\"").uppercase()
        } else if (!name.startsWith("X-")) return Relation.Unsafe
        index = parameter.range.last + 1
    }
    return when (type) {
        null, "PARENT" -> Relation.Parent
        "CHILD" -> Relation.Child
        "SIBLING" -> Relation.Other
        else -> Relation.Unsafe
    }
}

private fun validTaskUid(value: String) = value.length in 1..1024 && value.isNotBlank() && value.none(Char::isISOControl)

private class StepRow(val resource: DavResource) {
    private val doc = resource.document
    val uid = doc.values("UID").singleOrNull().orEmpty()
    val summary = doc.field("SUMMARY")
    val due = doc.field("DUE").ifBlank { null }
    val created = doc.field("CREATED")
    val completed = doc.field("COMPLETED")
    val done = taskDone(doc)
    private val relationships = doc.properties("RELATED-TO").map(::relationship).toList().zip(doc.values("RELATED-TO"))
    val parents = relationships.filter { it.first == Relation.Parent }.map { it.second }
    val parent = parents.singleOrNull()
    val hasChildren = relationships.any { it.first == Relation.Child }
    val writable = doc.kind == DavKind.Task && doc.writable && validTaskUid(uid) &&
        relationships.all { (type, target) -> type != Relation.Unsafe && validTaskUid(target) && target != uid }
}

internal class TaskSteps(rows: List<DavResource>) {
    private val entries = rows.map(::StepRow)
    private val members = entries.associateBy { it.resource }
    private val uidCounts = entries.groupingBy { it.uid }.eachCount()
    private val hrefCounts = entries.groupingBy { it.resource.href }.eachCount()
    private val referenced = entries.flatMap { it.parents }.toSet()
    private val roots = entries.filter { safe(it) && it.parents.isEmpty() }.associateBy { it.uid }
    private val leaves = entries.filter {
        safe(it) && !it.hasChildren && it.uid !in referenced && it.parent in roots
    }
    private val nested = leaves.map { it.resource }.toSet()
    private val steps = leaves.groupBy { it.parent }.mapValues { (_, children) ->
        children.sortedWith(compareBy({ it.created }, { it.summary })).map { it.resource }
    }

    private fun safe(row: StepRow) = row.writable && uidCounts[row.uid] == 1 && hrefCounts[row.resource.href] == 1

    fun contains(row: DavResource) = row in members && row.document.kind == DavKind.Task

    fun hasRoot(uid: String) = uid in roots

    fun rootUid(row: DavResource): String? {
        val entry = members[row] ?: return null
        return entry.uid.takeIf { roots[it] === entry }
    }

    fun children(parent: DavResource): List<DavResource> {
        val row = members[parent] ?: return emptyList()
        return if (roots[row.uid] === row) steps[row.uid].orEmpty() else emptyList()
    }

    fun parentUid(row: DavResource): String? = if (row in nested) members[row]?.parent else null

    fun ordered(): List<DavResource> {
        val top = entries.filter { it.resource !in nested }
        val open = top.filterNot { it.done }.sortedWith(compareBy<StepRow, String?>(nullsLast()) { it.due }.thenBy { it.summary })
        val done = top.filter { it.done }.sortedByDescending { it.completed }
        return buildList {
            for (row in open + done) {
                add(row.resource)
                addAll(children(row.resource))
            }
        }
    }

    fun change(
        parent: DavResource,
        action: StepAction,
        writeParent: () -> Unit,
        writeChild: (DavResource) -> Unit
    ): StepResult {
        require(parent in members)
        val targets = children(parent).filter { action == StepAction.Delete || members.getValue(it).done }
        require(targets.size <= 100)
        writeParent()
        var failed = 0
        for (target in targets) {
            try {
                writeChild(target)
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (_: Exception) {
                failed++
            }
        }
        return StepResult(targets.size - failed, failed)
    }
}
